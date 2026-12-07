/**
 * Keeping a workbook live after it is sent. Once every sheet is built, a figure the
 * report worked out (a card, a statement line, a table cell, a chart's series) is
 * written as an Excel formula over the cells that hold its inputs, wherever in the
 * workbook those cells are. With =TAP on, those cells read Tapestry through the add-in,
 * so refreshing them, or changing the As Of cell they all read, carries through every
 * figure worked out from them.
 *
 * A figure becomes a formula only when each of its inputs is a cell somewhere in the
 * workbook, and the formula, worked out over those cells' values, gives the figure the
 * report printed. Anything else keeps its value. Pure.
 */
import type { Binding } from './bindings';
import { compileFormula, type ReportDefinition } from './definition';
import { colLetter } from './excel-formula';
import type { WbChart, WbSheet } from './workbook-model';

type Node = Record<string, any>;
interface Loc {
  s: number;
  r: number;
  c: number;
}
interface Resolved {
  f: string;
  v: number | null;
}

const EXCEL_AGG: Record<string, string> = { SUM: 'SUM', AVG: 'AVERAGE', MIN: 'MIN', MAX: 'MAX' };
const close = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));
const quoteSheet = (name: string) => `'${name.replace(/'/g, "''")}'`;

/** Cells and their figures across the workbook, and a resolver from report formulas to Excel formulas over them. */
export class LiveCells {
  private readonly index = new Map<string, Loc>();
  private readonly named: Map<string, string>;
  private readonly queries: Set<string>;

  constructor(
    private readonly def: ReportDefinition,
    private readonly sheets: WbSheet[],
    private readonly bindings: Record<string, Binding>,
    private readonly asOfName: string | null,
  ) {
    this.named = new Map((def.names ?? []).map((n) => [n.name, n.formula]));
    this.queries = new Set(def.queries.map((q) => q.key));
    // Each record's field, at the first cell that shows it as a number (a table's cell before a card's).
    const rank = (style: string) => (style === 'cell' ? 0 : 1);
    const all = sheets.flatMap((sheet, s) => sheet.cells.map((cell) => ({ cell, s }))).sort((a, b) => rank(a.cell.style) - rank(b.cell.style));
    for (const { cell, s } of all) {
      const b = cell.bind ? bindings[cell.bind] : undefined;
      if (b?.kind !== 'attr' || !b.entityId || typeof cell.v !== 'number') continue;
      const key = `${b.entityId}|${b.attribute}`;
      if (!this.index.has(key)) this.index.set(key, { s, r: cell.r, c: cell.c });
    }
  }

  private cellAt(l: Loc) {
    return this.sheets[l.s].cells.find((x) => x.r === l.r && x.c === l.c);
  }

  private ref(from: number, l: Loc): string {
    const a = `${colLetter(l.c)}${l.r}`;
    return l.s === from ? a : `${quoteSheet(this.sheets[l.s].name)}!${a}`;
  }

  private num(l: Loc): number | null {
    const v = this.cellAt(l)?.v;
    return typeof v === 'number' ? v : null;
  }

  /** The record fields among a binding's inputs, by attribute. */
  private attrs(inputs: string[], attribute: string) {
    const seen = new Map<string, Binding & { kind: 'attr' }>();
    for (const k of inputs) {
      const b = this.bindings[k];
      if (b?.kind === 'attr' && b.attribute === attribute && b.entityId) seen.set(b.entityId, b);
    }
    return [...seen.values()];
  }

  private attributeOf(name: string): string {
    const dot = name.indexOf('.');
    const field = dot > 0 && this.queries.has(name.slice(0, dot)) ? name.slice(dot + 1) : name;
    return field.slice(field.lastIndexOf('.') + 1);
  }

  /** A report formula, with the bindings it was worked out from, as an Excel formula on sheet `from`. */
  resolve(text: string, inputs: string[], from: number, depth = 0): Resolved | null {
    if (depth > 8) return null;
    let node: Node;
    try {
      node = compileFormula(text) as Node;
    } catch {
      return null;
    }
    return this.walk(node, inputs, from, depth);
  }

  private walk(n: Node, inputs: string[], from: number, depth: number): Resolved | null {
    if ('const' in n) return typeof n.const === 'number' ? { f: String(n.const), v: n.const } : null;
    if (typeof n.ref === 'string') return this.name(n.ref, inputs, from, depth);
    if (n.op) {
      const args = (n.args as Node[]).map((a) => this.walk(a, inputs, from, depth));
      if (args.some((a) => !a)) return null;
      const [a, b] = args as Resolved[];
      if (n.op === 'neg') return { f: `-(${a.f})`, v: a.v === null ? null : -a.v };
      const v = a.v === null || b.v === null ? null : n.op === 'add' ? a.v + b.v : n.op === 'sub' ? a.v - b.v : n.op === 'mul' ? a.v * b.v : b.v === 0 ? null : a.v / b.v;
      const sym = { add: '+', sub: '-', mul: '*', div: '/' }[n.op as string];
      return sym ? { f: `(${a.f}${sym}${b.f})`, v } : null;
    }
    const fn = String(n.fn).toUpperCase();
    const args = (n.args ?? []) as Node[];
    if (EXCEL_AGG[fn] && args.length === 1 && typeof args[0].ref === 'string' && !this.queries.has(args[0].ref)) {
      const found = this.attrs(inputs, this.attributeOf(args[0].ref)).map((b) => this.index.get(`${b.entityId}|${b.attribute}`));
      if (!found.length || found.some((l) => !l)) return null;
      const locs = found as Loc[];
      const values = locs.map((l) => this.num(l)).filter((v): v is number => v !== null);
      const v = !values.length ? null : fn === 'SUM' ? values.reduce((t, x) => t + x, 0) : fn === 'AVG' ? values.reduce((t, x) => t + x, 0) / values.length : fn === 'MIN' ? Math.min(...values) : Math.max(...values);
      return { f: `${EXCEL_AGG[fn]}(${this.ranges(from, locs).join(',')})`, v };
    }
    return null;
  }

  private name(name: string, inputs: string[], from: number, depth: number): Resolved | null {
    if (name === 'AS_OF' || name === 'KNOWN_AT' || name.startsWith('SUBJECT_')) return null;
    const formula = this.named.get(name);
    if (formula !== undefined) {
      // The named formula's own binding is among the inputs: resolve it over its own inputs.
      for (const k of inputs) {
        const b = this.bindings[k];
        if (b?.kind === 'derived' && b.formula === formula) {
          const r = this.resolve(formula, b.inputs, from, depth + 1);
          return r ? { f: `(${r.f})`, v: r.v } : null;
        }
        if (b?.kind === 'attr' && this.attributeOf(formula.trim()) === b.attribute) return this.resolve(formula, inputs, from, depth + 1);
      }
      return null;
    }
    const found = this.attrs(inputs, this.attributeOf(name));
    if (found.length !== 1) return null;
    const l = this.index.get(`${found[0].entityId}|${found[0].attribute}`);
    return l ? { f: this.ref(from, l), v: this.num(l) } : null;
  }

  /** Cells as ranges: runs of rows in one column of one sheet become A5:A12. */
  private ranges(from: number, locs: Loc[]): string[] {
    const sorted = [...locs].sort((a, b) => a.s - b.s || a.c - b.c || a.r - b.r);
    const out: string[] = [];
    for (let i = 0; i < sorted.length; ) {
      let j = i;
      while (j + 1 < sorted.length && sorted[j + 1].s === sorted[i].s && sorted[j + 1].c === sorted[i].c && sorted[j + 1].r === sorted[j].r + 1) j++;
      const a = this.ref(from, sorted[i]);
      out.push(j === i ? a : `${a}:${colLetter(sorted[j].c)}${sorted[j].r}`);
      i = j + 1;
    }
    return out;
  }

  /** Write every worked-out figure that is still a plain value as a formula over the cells it came from. */
  liven(): number {
    let n = 0;
    this.sheets.forEach((sheet, s) => {
      for (const cell of sheet.cells) {
        if (cell.f || typeof cell.v !== 'number' || !cell.bind) continue;
        const b = this.bindings[cell.bind];
        if (b?.kind !== 'derived') continue;
        const r = this.resolve(b.formula, b.inputs, s);
        // Only when the formula over the cells gives the figure the report printed.
        if (r && /[A-Z]+\d/.test(r.f) && close(r.v, cell.v)) {
          cell.f = r.f;
          n++;
        }
      }
    });
    return n;
  }

  /**
   * A chart's categories and series as ranges of a table's cells, when the chart reads
   * the rows the table shows: its categories are one column's cells in rows that follow
   * on, and each series is another column with the same figures in the same rows.
   */
  linkChart(chart: WbChart) {
    const binds = chart.chart.categoryBinds ?? [];
    if (!binds.length || binds.length !== chart.chart.categories.length) return;
    const cats: Loc[] = [];
    for (const k of binds) {
      const b = k ? this.bindings[k] : undefined;
      if (b?.kind !== 'attr' || !b.entityId) return;
      // The category cell shows the field as text (a quarter), so look it up by its binding.
      const at = this.findBound(k!);
      if (!at) return;
      cats.push(at);
    }
    const s = cats[0].s;
    if (cats.some((l, i) => l.s !== s || l.c !== cats[0].c || (i > 0 && l.r !== cats[i - 1].r + 1))) return;
    const sheet = this.sheets[s];
    const name = quoteSheet(sheet.name);
    const abs = (c: number, r1: number, r2: number) => `${name}!$${colLetter(c)}$${r1}:$${colLetter(c)}$${r2}`;
    const r1 = cats[0].r;
    const r2 = cats[cats.length - 1].r;
    const columns = [...new Set(sheet.cells.filter((x) => x.r === r1 && typeof x.v === 'number').map((x) => x.c))];
    const refs = chart.chart.series.map((se) => {
      for (const c of columns) {
        const ok = se.points.every((p, i) => {
          const v = sheet.cells.find((x) => x.r === cats[i].r && x.c === c)?.v;
          return typeof v === 'number' ? close(v, p.value) : p.value === null;
        });
        if (ok) return abs(c, r1, r2);
      }
      return null;
    });
    if (refs.every((x) => !x)) return;
    chart.categoryRef = abs(cats[0].c, r1, r2);
    chart.seriesRefs = refs;
  }

  private findBound(key: string): Loc | null {
    for (const [s, sheet] of this.sheets.entries()) {
      const cell = sheet.cells.find((x) => x.bind === key && x.style === 'cell');
      if (cell) return { s, r: cell.r, c: cell.c };
    }
    const b = this.bindings[key];
    if (b?.kind !== 'attr') return null;
    // Bound under another key with the same record and field (printed differently).
    for (const [s, sheet] of this.sheets.entries()) {
      const cell = sheet.cells.find((x) => {
        const o = x.bind ? this.bindings[x.bind] : undefined;
        return x.style === 'cell' && o?.kind === 'attr' && o.entityId === b.entityId && o.attribute === b.attribute;
      });
      if (cell) return { s, r: cell.r, c: cell.c };
    }
    return null;
  }
}
