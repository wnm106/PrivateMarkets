/**
 * The interpreter: a report definition and the data bound for one subject, in;
 * the document's blocks, every figure's binding, and the checks' results, out.
 * Layout (layout.ts) then places the blocks on pages.
 */
import { Binder, type Binding, type BoundData, type DataRow } from './bindings';
import { textFields, type BandDef, type BarsDef, type LinesDef, type ReportDefinition, type TableDef } from './definition';
import { Evaluator, truthy, type Scope, type Value } from './formula';
import { formatValue, NOT_AVAILABLE, toNumber } from './format';
import { layoutDocument, type BarItem, type Column, type DocBlock, type DocSpec, type Row } from './layout';
import type { LaidReport, LayoutEvents } from './model';
import type { Theme } from './theme';
import type { TypeSetter } from './typesetter';

export interface CheckResult {
  key: string;
  label: string;
  difference: number | null;
  ties: boolean;
  bind: string;
}

export interface BuiltDocument {
  spec: DocSpec;
  bindings: Record<string, Binding>;
  checks: CheckResult[];
  problems: string[];
}

export interface RenderedDocument extends BuiltDocument {
  report: LaidReport;
  events: LayoutEvents;
}

export function buildDocument(def: ReportDefinition, data: BoundData): BuiltDocument {
  const binder = new Binder(data);
  const ev = new Evaluator(def, data, binder);
  const checks = new Map<string, CheckResult>();

  /** Text with fields; bound to its one field, or to all of them when there are several. */
  const text = (t: string, scope: Scope, label: string): { text: string; bind?: string } => {
    const fields = textFields(t);
    if (!fields.length) return { text: t };
    let out = t;
    const binds: string[] = [];
    for (const f of fields) {
      const r = ev.field(f.formula, f.format, scope, f.formula);
      out = out.replace(f.match, r.display);
      binds.push(r.bind);
    }
    if (fields.length === 1 && t.trim() === fields[0].match) return { text: out, bind: binds[0] };
    return { text: out, bind: binder.derived(label, `Text quoting ${binds.length} figure${binds.length === 1 ? '' : 's'}`, binds, null, `${binds.length} figures`) };
  };

  const check = (key: string): CheckResult => {
    let c = checks.get(key);
    if (c) return c;
    const d = (def.checks ?? []).find((x) => x.key === key)!;
    const r = ev.evaluate(d.formula, {});
    const diff = toNumber(r.value);
    const ties = diff !== null && Math.abs(diff) <= (d.tolerance ?? 0.5);
    const display = diff === null ? 'not evaluable' : ties ? 'ties' : `off by ${formatValue(diff, d.format)}`;
    c = { key, label: d.label, difference: diff, ties, bind: binder.derived(`Check: ${d.label}`, d.formula, r.inputs, diff, display) };
    checks.set(key, c);
    return c;
  };

  const sortRows = (rows: DataRow[], sort: TableDef['sort'], query: string, scope: Scope) => {
    if (!sort?.length) return rows;
    const keyed = rows.map((row) => ({ row, keys: sort.map((s) => ev.evaluate(s.by, { row, rowQuery: query, parent: scope }).value) }));
    keyed.sort((a, b) => {
      for (let i = 0; i < sort.length; i++) {
        const c = compare(a.keys[i], b.keys[i]);
        if (c) return sort[i].dir === 'desc' ? -c : c;
      }
      return 0;
    });
    return keyed.map((k) => k.row);
  };

  const rowsFor = (from: string, where: string | undefined, scope: Scope) => {
    const rows = ev.rowsOf(from, scope);
    return where ? rows.filter((row) => truthy(ev.evaluate(where, { row, rowQuery: from, parent: scope }).value)) : rows;
  };

  const groupsOf = (rows: DataRow[], from: string, scope: Scope, value: string, format: string | undefined, blank: string) => {
    const groups = new Map<string, { label: string; rows: DataRow[]; bind?: string }>();
    for (const row of rows) {
      const g = ev.field(value, format, { row, rowQuery: from, parent: scope }, 'Group', '');
      const label = g.display || blank;
      let entry = groups.get(label);
      if (!entry) {
        entry = { label, rows: [], bind: g.display ? g.bind : undefined };
        groups.set(label, entry);
      }
      entry.rows.push(row);
    }
    return [...groups.values()];
  };

  const table = (b: TableDef, scope: Scope, at: string): DocBlock => {
    const columns: Column[] = b.columns.map((c) => ({ header: c.header, width: c.width, align: c.align ?? 'left' }));
    const all = sortRows(rowsFor(b.from, b.where, scope), b.sort, b.from, scope).slice(0, b.limit ?? Infinity);
    const rows: Row[] = [];
    const dataRow = (row: DataRow): Row => {
      const cells = b.columns.map((c) => ev.field(c.value, c.format, { row, rowQuery: b.from, parent: scope }, c.header));
      return { kind: 'data', cells: cells.map((c) => c.display), bind: cells.map((c) => c.bind), origin: b.columns.map((_, j) => `${at}/columns/${j}/value`) };
    };
    const totals = (kind: 'subtotal' | 'total', label: string, groupRows: DataRow[]): Row => {
      const groupScope: Scope = { rows: groupRows, rowsQuery: b.from, parent: scope };
      const cells = b.columns.map((c, i) => (i === 0 || !c.total ? null : ev.field(c.total, c.format, groupScope, `${c.header}, ${label}`)));
      return { kind, cells: cells.map((c, i) => (i === 0 ? label : c?.display ?? '')), bind: cells.map((c) => c?.bind), origin: b.columns.map((c, j) => (j && c.total ? `${at}/columns/${j}/total` : undefined)) };
    };
    if (b.groupBy) {
      const gb = b.groupBy;
      let groups = groupsOf(all, b.from, scope, gb.value, gb.format, gb.blank ?? 'Unclassified');
      if (gb.sortBy) {
        const keyed = groups.map((g) => ({ g, k: ev.evaluate(gb.sortBy!, { rows: g.rows, rowsQuery: b.from, parent: scope }).value }));
        keyed.sort((x, y) => compare(x.k, y.k) * (gb.dir === 'asc' ? 1 : -1));
        groups = keyed.map((x) => x.g);
      } else groups.sort((x, y) => x.label.localeCompare(y.label) * (gb.dir === 'desc' ? -1 : 1));
      const policy = gb.subtotals ?? 'many';
      for (const g of groups) {
        rows.push({ kind: 'group', cells: [g.label, ...b.columns.slice(1).map(() => '')], bind: [g.bind], origin: [`${at}/groupBy/value`] });
        for (const row of g.rows) rows.push(dataRow(row));
        if (policy === 'always' || (policy === 'many' && g.rows.length > 1)) rows.push(totals('subtotal', `Total ${g.label}`, g.rows));
      }
    } else for (const row of all) rows.push(dataRow(row));
    if (b.total && all.length) rows.push(totals('total', b.total.label, all));
    return { kind: 'table', caption: text(b.caption, scope, b.caption).text, columns, rows, empty: text(b.empty, scope, 'Empty').text, hideEmpty: b.hideEmptyColumns };
  };

  const bars = (b: BarsDef, scope: Scope, at: string): DocBlock => {
    const rows = rowsFor(b.from, b.where, scope);
    const groups = groupsOf(rows, b.from, scope, b.group, b.groupFormat, b.blank ?? 'Unclassified')
      .map((g) => ({ g, r: ev.field(b.value, b.format, { rows: g.rows, rowsQuery: b.from, parent: scope }, `${b.caption}: ${g.label}`) }))
      .sort((x, y) => (toNumber(y.r.value) ?? 0) - (toNumber(x.r.value) ?? 0));
    const top = b.top ?? 12;
    const items: BarItem[] = groups.slice(0, top).map(({ g, r }) => ({ label: g.label, value: toNumber(r.value) ?? 0, display: r.display, bind: r.bind, origin: `${at}/value` }));
    const rest = groups.slice(top);
    if (rest.length) {
      const restRows = rest.flatMap((x) => x.g.rows);
      const label = `${rest.length} other${rest.length === 1 ? '' : 's'}`;
      const r = ev.field(b.value, b.format, { rows: restRows, rowsQuery: b.from, parent: scope }, `${b.caption}: ${label}`);
      items.push({ label, value: toNumber(r.value) ?? 0, display: r.display, bind: r.bind, origin: `${at}/value` });
    }
    // A chart with nothing to draw is one quiet line under its caption, like an empty table.
    if (!groups.some(({ r }) => r.value !== null)) {
      return { kind: 'table', caption: text(b.caption, scope, b.caption).text, columns: [], rows: [], empty: text(b.empty ?? 'No values are on file to chart.', scope, 'Empty').text };
    }
    return { kind: 'bars', caption: text(b.caption, scope, b.caption).text, items, labelWidth: b.labelWidth };
  };

  const lines = (b: LinesDef, scope: Scope, at: string): DocBlock => {
    const cells = b.lines.map((l) => ({ l, r: ev.field(l.value, l.format, scope, l.label) }));
    const any = cells.some((c) => c.r.value !== null);
    return {
      kind: 'table',
      caption: text(b.caption, scope, b.caption).text,
      columns: [{ header: '', width: 0, align: 'left' }, { header: text(b.columnHeader, scope, 'Column').text, width: 0, align: 'right' }],
      rows: any ? cells.map(({ l, r }, i) => ({ kind: l.kind ?? 'data', cells: [l.label, r.display], bind: [undefined, r.bind], origin: [undefined, `${at}/lines/${i}/value`] })) : [],
      empty: text(b.empty, scope, 'Empty').text,
    };
  };

  const blocks: DocBlock[] = [];
  // `path` is where each band is in the definition, as a pointer: /body/3, /body/5/then/0.
  const walk = (bands: BandDef[], scope: Scope, path: string) => {
    bands.forEach((b, index) => {
      const at = `${path}/${index}`;
      switch (b.kind) {
        case 'heading': {
          const t = text(b.text, scope, 'Heading');
          blocks.push({ kind: 'heading', text: t.text, level: b.level ?? 2, bind: t.bind, origin: `${at}/text` });
          break;
        }
        case 'paragraph': {
          const t = text(b.text, scope, b.text.slice(0, 60));
          blocks.push({ kind: 'paragraph', text: t.text, tone: b.tone ?? 'body', bind: t.bind, origin: `${at}/text` });
          break;
        }
        case 'kpis':
          blocks.push({ kind: 'kpis', items: b.items.map((it, i) => ({ label: it.label, ...pick(ev.field(it.value, it.format, scope, it.label)), origin: `${at}/items/${i}/value` })) });
          break;
        case 'check': {
          const c = check(b.key);
          const d = (def.checks ?? []).find((x) => x.key === b.key)!;
          const said = c.difference === null ? `Check: ${c.label}; it could not be worked out from the data.` : c.ties ? `Check: ${c.label}; it ties.` : `Check: ${c.label}; it is off by ${formatValue(c.difference, d.format)}.`;
          blocks.push({ kind: 'paragraph', text: said, tone: 'note', bind: c.bind, origin: `/checks/${(def.checks ?? []).indexOf(d)}/formula`, after: 14 });
          break;
        }
        case 'table':
          blocks.push(table(b, scope, at));
          break;
        case 'bars':
          blocks.push(bars(b, scope, at));
          break;
        case 'lines':
          blocks.push(lines(b, scope, at));
          break;
        case 'pagebreak':
          blocks.push({ kind: 'pagebreak' });
          break;
        case 'when': {
          const shown = truthy(ev.evaluate(b.test, scope).value);
          walk(shown ? b.then : b.otherwise ?? [], scope, `${at}/${shown ? 'then' : 'otherwise'}`);
          break;
        }
        case 'repeat':
          for (const row of sortRows(ev.rowsOf(b.over, scope), b.sort, b.over, scope)) walk(b.body, { row, rowQuery: b.over, parent: scope }, `${at}/body`);
          break;
      }
    });
  };
  walk(def.body, {}, '/body');
  for (const c of def.checks ?? []) check(c.key);

  // A lines table spans the content width: label column and figure column.
  const contentW = def.page.width - def.page.margin.left - def.page.margin.right;
  for (const b of blocks) if (b.kind === 'table' && b.columns.length === 2 && b.columns[0].width === 0) {
    b.columns[1].width = Math.min(140, contentW * 0.3);
    b.columns[0].width = contentW - b.columns[1].width;
  }

  const spec: DocSpec = {
    code: def.code,
    width: def.page.width,
    height: def.page.height,
    margin: def.page.margin,
    header: { left: text(def.header?.left ?? def.name, {}, 'Header').text, right: text(def.header?.right ?? '{{ SUBJECT_NAME }}', {}, 'Header').text },
    footer: { left: text(def.footer?.left ?? 'As of {{ AS_OF | date }}, known {{ KNOWN_AT | date }}.', {}, 'Footer').text },
    blocks,
  };
  return { spec, bindings: binder.all, checks: [...checks.values()], problems: ev.problems };
}

export function renderDocument(def: ReportDefinition, data: BoundData, ts: TypeSetter, theme: Theme): RenderedDocument {
  const built = buildDocument(def, data);
  const { report, events } = layoutDocument(built.spec, ts, theme, (s) => !s || s === NOT_AVAILABLE);
  return { ...built, report, events };
}

const pick = (f: { display: string; bind: string }) => ({ value: f.display, bind: f.bind });

/** The value at a pointer into a definition (/body/3/items/1/value), or undefined. */
export function atPointer(def: unknown, pointer: string): unknown {
  let node: any = def;
  for (const part of pointer.split('/').filter(Boolean)) {
    if (node === null || typeof node !== 'object') return undefined;
    node = node[part];
  }
  return node;
}

/** A copy of a definition with the value at a pointer replaced. */
export function withPointer<T>(def: T, pointer: string, value: unknown): T {
  const parts = pointer.split('/').filter(Boolean);
  if (!parts.length) return value as T;
  const copy: any = Array.isArray(def) ? [...(def as any)] : { ...(def as any) };
  const [head, ...rest] = parts;
  copy[head] = rest.length ? withPointer(copy[head], `/${rest.join('/')}`, value) : value;
  return copy;
}

function compare(a: Value, b: Value): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na !== null && nb !== null) return na - nb;
  return String(a).localeCompare(String(b));
}
