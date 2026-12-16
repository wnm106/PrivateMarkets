/**
 * Project a borrower's statements from attribute definitions.
 * Labels, order, and sign live on the attributes. The formula is the
 * calculation expression, synced from the calculation row. This module
 * evaluates that expression across quarters, months, and a trailing column.
 * PRIOR, TRAIL, CUMSUM, and WHEN_PRIOR read the period series.
 */

export type StatementRollup = 'SUM' | 'PERIOD_END' | 'NONE';
export type StatementRole = 'line' | 'sub' | 'total' | 'net' | 'ratio' | 'section';
export type StatementPlacement = 'grid' | 'headline' | 'both' | 'caption';

export type StatementExpr =
  | { const: number }
  | { ref: string }
  | { op: 'neg' | 'prior' | 'cumsum' | 'when_prior'; args: [StatementExpr] }
  | { op: 'trail'; args: [StatementExpr]; periods: number }
  | { op: 'add' | 'sub' | 'mul' | 'div'; args: [StatementExpr, StatementExpr] };

export interface StatementAttribute {
  code: string;
  name: string;
  dataType: string;
  section: string;
  order: number;
  visible: boolean;
  displayFormat: string | null;
  formula: StatementExpr | null;
  dependencies: string[];
  rollup: StatementRollup;
  role: StatementRole;
  indent: boolean;
  sign: number;
  blankZero: boolean;
  placement: StatementPlacement;
  hideWhen: string[];
  headlineOrder: number | null;
  captionCode: string | null;
  captionPrefix: string;
  captionSuffix: string;
  captionDate: 'short' | 'long' | null;
}

export interface StatementPeriod {
  end: string;
  values: Record<string, number | null>;
  entityId?: string;
  entityName?: string;
}

/** A plan statement's link to its borrower. */
export const PLAN_STATEMENT_LINK = 'STATEMENT_PLAN_ISSUER';
/**
 * The field that says whether a statement is Actual, Budget or Forecast, and the
 * one that says how long a period it covers. With the issuer and the period end
 * they are the statement's key (identifier STATEMENT_KEY).
 */
export const BASIS_FIELD = 'STATEMENT_BASIS';
export const PERIOD_TYPE_FIELD = 'STATEMENT_PERIOD_TYPE';

/**
 * A borrower's reported quarters, then its forecast for the quarters after them.
 * The forecast is the borrower's plan statements with basis FORECAST, kept apart
 * from what it reports (STATEMENT_PLAN_ISSUER). Only quarters after the last one
 * reported, and not yet ended at the As Of date, are taken from it: a reported
 * quarter always wins over its forecast, and a quarter that has ended is waiting
 * for its report, not a projection. Budgets are not a projection and are left out.
 */
export function withForecastQuarters(reported: StatementPeriod[], forecasts: StatementPeriod[], asOf: string): StatementPeriod[] {
  const month = (iso: string) => iso.slice(0, 7);
  const lastReported = reported.reduce((latest, period) => (month(period.end) > latest ? month(period.end) : latest), '');
  const asOfMonth = month(asOf);
  const taken = new Map<string, StatementPeriod>();
  for (const period of forecasts) {
    const key = month(period.end);
    if (key <= lastReported || period.end.slice(0, 10) <= asOf.slice(0, 10) || key < asOfMonth) continue;
    if (!taken.has(key)) taken.set(key, period);
  }
  return [...reported, ...[...taken.values()].sort((a, b) => a.end.localeCompare(b.end))];
}

export interface StatementColumn {
  key: string;
  label: string;
  sublabel: string;
  end: string;
  actual: boolean;
  forecastStart: boolean;
  pinned: boolean;
  values: Record<string, number | null>;
  entityId?: string;
  entityName?: string;
  /** Twelve months: the actual quarters added up, last one last. */
  window?: StatementColumn[];
  /** Twelve months: the quarter before the window, for a formula that reads the prior period. */
  before?: StatementColumn | null;
  /** A quarter: the quarters before it, oldest first. Twelve months: every quarter through the last one in the window. */
  history?: StatementColumn[];
  /** A month: the quarter it is a third of. */
  quarter?: StatementColumn;
}

export interface StatementProjection {
  columns: StatementColumn[];
  pinned: StatementColumn | null;
  firstEnd: string | null;
  lastEnd: string | null;
  error: string | null;
}

export interface RegisterAttribute {
  attributeCode: string;
  attributeName: string;
  dataType?: string | null;
  displaySection?: string | null;
  displayGroup?: number | null;
  isVisible?: boolean | null;
  derivationFormula?: string | null;
  derivationDependencies?: string[] | null;
  displayFormat?: string | null;
  validationRules?: unknown;
  periodRollup?: string | null;
}

export interface RegisterSection {
  sectionName: string;
  displayOrder?: number | null;
}

const NUMERIC = new Set(['NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL']);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface Scope {
  ref: (code: string) => number | null;
  prior: (code: string) => number | null;
  cumsum: (code: string) => number | null;
  trail: (code: string, periods: number) => number | null;
  hasPrior: boolean;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function parseExpr(value: unknown): StatementExpr | null {
  const node = typeof value === 'string' ? asObject(value) : value;
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  const record = node as Record<string, unknown>;
  if (typeof record.const === 'number') return { const: record.const };
  if (typeof record.ref === 'string') return { ref: record.ref };
  const args = Array.isArray(record.args) ? record.args.map(parseExpr) : [];
  if (args.some((arg) => arg == null)) return null;
  const parsed = args as StatementExpr[];
  const fn = typeof record.fn === 'string' ? record.fn.toUpperCase() : '';
  if (fn === 'NEG' || fn === 'PRIOR' || fn === 'CUMSUM' || fn === 'WHEN_PRIOR') {
    if (parsed.length !== 1) return null;
    const op = fn === 'NEG' ? 'neg' : fn === 'PRIOR' ? 'prior' : fn === 'CUMSUM' ? 'cumsum' : 'when_prior';
    return { op, args: [parsed[0]] };
  }
  if (fn === 'TRAIL') {
    if (parsed.length < 1) return null;
    const count = parsed[1] && 'const' in parsed[1] ? parsed[1].const : 4;
    const periods = count > 0 ? count : 4;
    return { op: 'trail', args: [parsed[0]], periods };
  }
  if (fn === 'ADD' || fn === 'SUB' || fn === 'MUL' || fn === 'DIV') {
    if (parsed.length !== 2) return null;
    const op = fn === 'ADD' ? 'add' : fn === 'SUB' ? 'sub' : fn === 'MUL' ? 'mul' : 'div';
    return { op, args: [parsed[0], parsed[1]] };
  }
  if (record.op === 'neg' || record.op === 'prior' || record.op === 'cumsum' || record.op === 'when_prior') {
    if (parsed.length !== 1) return null;
    return { op: record.op, args: [parsed[0]] };
  }
  if (record.op === 'trail') {
    if (parsed.length !== 1) return null;
    const periods = typeof record.periods === 'number' && record.periods > 0 ? record.periods : 4;
    return { op: 'trail', args: [parsed[0]], periods };
  }
  if (record.op === 'add' || record.op === 'sub' || record.op === 'mul' || record.op === 'div') {
    if (parsed.length !== 2) return null;
    return { op: record.op, args: [parsed[0], parsed[1]] };
  }
  return null;
}

function exprRefs(expr: StatementExpr): string[] {
  if ('const' in expr) return [];
  if ('ref' in expr) return [expr.ref];
  return expr.args.flatMap(exprRefs);
}

function evaluate(expr: StatementExpr, scope: Scope): number | null {
  if ('const' in expr) return Number.isFinite(expr.const) ? expr.const : null;
  if ('ref' in expr) return scope.ref(expr.ref);
  if (expr.op === 'prior') {
    const inner = expr.args[0];
    return 'ref' in inner ? scope.prior(inner.ref) : null;
  }
  if (expr.op === 'cumsum') {
    const inner = expr.args[0];
    return 'ref' in inner ? scope.cumsum(inner.ref) : null;
  }
  if (expr.op === 'when_prior') return scope.hasPrior ? evaluate(expr.args[0], scope) : null;
  if (expr.op === 'trail') {
    const inner = expr.args[0];
    return 'ref' in inner ? scope.trail(inner.ref, expr.periods) : null;
  }
  if (expr.op === 'neg') {
    const value = evaluate(expr.args[0], scope);
    return value == null ? null : -value;
  }
  if (expr.op !== 'add' && expr.op !== 'sub' && expr.op !== 'mul' && expr.op !== 'div') return null;
  const left = evaluate(expr.args[0], scope);
  const right = evaluate(expr.args[1], scope);
  if (left == null || right == null) return null;
  if (expr.op === 'add') return left + right;
  if (expr.op === 'sub') return left - right;
  if (expr.op === 'mul') return left * right;
  if (right === 0) return null;
  return left / right;
}

function rollupOf(value: unknown): StatementRollup {
  return value === 'SUM' || value === 'PERIOD_END' || value === 'NONE' ? value : 'NONE';
}

function roleOf(value: unknown): StatementRole {
  return value === 'sub' || value === 'total' || value === 'net' || value === 'ratio' || value === 'section' ? value : 'line';
}

function placementOf(value: unknown, visible: boolean): StatementPlacement {
  if (value === 'grid' || value === 'headline' || value === 'both' || value === 'caption') return value;
  return visible ? 'grid' : 'caption';
}

export function statementAttributesFromRegister(rows: RegisterAttribute[]): StatementAttribute[] {
  return rows.filter((row) => row.attributeCode && row.attributeName && asObject(asObject(row.validationRules)?.statementLine)).map((row) => {
    const rules = asObject(row.validationRules);
    const line = asObject(rules?.statementLine) || {};
    const formula = parseExpr(row.derivationFormula);
    const declared = Array.isArray(row.derivationDependencies) ? row.derivationDependencies.filter((code) => typeof code === 'string') : [];
    const visible = row.isVisible !== false;
    return {
      code: row.attributeCode,
      name: row.attributeName,
      dataType: (row.dataType || 'STRING').toUpperCase(),
      section: (row.displaySection || 'General').trim() || 'General',
      order: row.displayGroup ?? 0,
      visible,
      displayFormat: row.displayFormat || null,
      formula,
      dependencies: [...new Set([...declared, ...(formula ? exprRefs(formula) : [])])],
      rollup: rollupOf(line.rollup || row.periodRollup),
      role: roleOf(line.role),
      indent: line.indent === true,
      sign: typeof line.sign === 'number' && line.sign !== 0 ? line.sign : 1,
      blankZero: line.blankZero === true,
      placement: placementOf(line.placement, visible),
      hideWhen: Array.isArray(line.hideWhen) ? line.hideWhen.filter((item): item is string => typeof item === 'string') : [],
      headlineOrder: typeof line.headlineOrder === 'number' ? line.headlineOrder : null,
      captionCode: typeof line.captionCode === 'string' ? line.captionCode : null,
      captionPrefix: typeof line.captionPrefix === 'string' ? line.captionPrefix : '',
      captionSuffix: typeof line.captionSuffix === 'string' ? line.captionSuffix : '',
      captionDate: line.captionDate === 'short' || line.captionDate === 'long' ? line.captionDate : null,
    };
  });
}

export interface StatementLayoutLine {
  code: string;
  label?: string | null;
  order?: number | null;
  section?: string | null;
}

/** The lines a template assigns, with the wording and order that template uses. */
export interface StatementLayout {
  name?: string | null;
  lines: StatementLayoutLine[];
}

/**
 * One layout from several, for a borrower whose periods changed template.
 * Every line any of them lists is kept. The last layout sets wording and order.
 */
export function mergeStatementLayouts(layouts: StatementLayout[]): StatementLayout | null {
  const usable = layouts.filter((layout) => layout.lines.length > 0);
  if (usable.length === 0) return null;
  const lines = new Map<string, StatementLayoutLine>();
  for (const layout of usable) {
    for (const line of layout.lines) lines.set(line.code, line);
  }
  return { name: usable[usable.length - 1].name ?? null, lines: [...lines.values()] };
}

/**
 * Show only the lines a template assigns. A line the template leaves out stays
 * in the list as a caption, so a subtotal that depends on it still calculates.
 * A heading with no line left under it is dropped with its lines.
 */
export function applyStatementLayout(attributes: StatementAttribute[], layout: StatementLayout | null | undefined): StatementAttribute[] {
  if (!layout || layout.lines.length === 0) return attributes;
  const lines = new Map(layout.lines.map((line) => [line.code, line]));
  const orders = layout.lines.map((line) => line.order).filter((order): order is number => typeof order === 'number' && Number.isFinite(order));
  // A template that never set an order leaves every line at the same number.
  const ordered = orders.length === layout.lines.length && new Set(orders).size > 1;

  const laid = attributes.map((attr): StatementAttribute => {
    const line = lines.get(attr.code);
    if (!line) return attr.dataType === 'DATE' ? attr : { ...attr, placement: 'caption' };
    return {
      ...attr,
      name: (line.label || '').trim() || attr.name,
      order: ordered ? (line.order as number) : attr.order,
      section: (line.section || '').trim() || attr.section,
    };
  });

  const empty = new Set<string>();
  for (const section of new Set(laid.map((attr) => attr.section))) {
    const rows = laid
      .filter((attr) => attr.section === section && isGridLine(attr))
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
    rows.forEach((row, index) => {
      if (row.role !== 'section') return;
      const next = rows[index + 1];
      if (!next || next.role === 'section') empty.add(row.code);
    });
  }
  return empty.size === 0 ? laid : laid.map((attr) => (empty.has(attr.code) ? { ...attr, placement: 'caption' } : attr));
}

export function isGridLine(attr: StatementAttribute): boolean {
  if (attr.placement !== 'grid' && attr.placement !== 'both') return false;
  if (attr.role === 'section') return true;
  if (!attr.visible) return false;
  return NUMERIC.has(attr.dataType);
}

export function isHeadline(attr: StatementAttribute): boolean {
  return attr.placement === 'headline' || attr.placement === 'both';
}

export function gridSections(attributes: StatementAttribute[], sections: RegisterSection[]): string[] {
  const present = new Set(attributes.filter(isGridLine).map((attr) => attr.section));
  const known = [...sections]
    .filter((section) => present.has(section.sectionName))
    .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0) || a.sectionName.localeCompare(b.sectionName))
    .map((section) => section.sectionName);
  const extra = [...present].filter((name) => !known.includes(name)).sort((a, b) => a.localeCompare(b));
  return [...known, ...extra];
}

export function linesForSection(attributes: StatementAttribute[], section: string, grain: string): StatementAttribute[] {
  return attributes
    .filter((attr) => attr.section === section && isGridLine(attr) && !attr.hideWhen.includes(grain))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

export function headlineAttributes(attributes: StatementAttribute[]): StatementAttribute[] {
  return attributes
    .filter(isHeadline)
    .sort((a, b) => (a.headlineOrder ?? a.order) - (b.headlineOrder ?? b.order) || a.name.localeCompare(b.name));
}

export function periodEndValue(
  attributes: StatementAttribute[],
  raw: Record<string, unknown>,
  textOf: (value: unknown) => string,
): string {
  const date = attributes
    .filter((attr) => attr.dataType === 'DATE')
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))[0];
  if (!date) return '';
  return textOf(raw[date.code]).slice(0, 10);
}

export function readStatementAmounts(
  attributes: StatementAttribute[],
  raw: Record<string, unknown>,
  amountOf: (value: unknown) => number,
): Record<string, number | null> {
  const values: Record<string, number | null> = {};
  for (const attr of attributes) {
    if (attr.formula || attr.role === 'section' || !NUMERIC.has(attr.dataType)) continue;
    values[attr.code] = amountOf(raw[attr.code]);
  }
  return values;
}

function day(value: string): string {
  return value.slice(0, 10);
}

function addMonths(iso: string, count: number): string {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const date = Number(iso.slice(8, 10));
  const cursor = new Date(Date.UTC(year, month - 1 + count, 1));
  const dim = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).getUTCDate();
  const y = cursor.getUTCFullYear();
  const m = String(cursor.getUTCMonth() + 1).padStart(2, '0');
  const d = String(Math.min(date || 1, dim)).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function quarterLabel(end: string): string {
  const month = Number(end.slice(5, 7));
  return `Q${Math.ceil((month || 1) / 3)} ${end.slice(0, 4)}`;
}

function monthLabel(end: string): string {
  const month = Number(end.slice(5, 7));
  return `${MONTHS[(month || 1) - 1]} ${end.slice(0, 4)}`;
}

function sumOf(values: Array<number | null>): number | null {
  const nums = values.filter((value): value is number => value != null && Number.isFinite(value));
  return nums.length ? nums.reduce((total, value) => total + value, 0) : null;
}

function derivedOrder(attributes: StatementAttribute[]): string[] {
  const derived = attributes.filter((attr) => attr.formula);
  if (derived.length === 0) return [];
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const byCode = new Map(derived.map((attr) => [attr.code, attr]));
  const codes = new Set(derived.map((attr) => attr.code));
  const walk = (code: string): number => {
    const known = depth.get(code);
    if (known != null) return known;
    if (visiting.has(code)) throw new Error(`Calculated attribute cycle: ${code}`);
    visiting.add(code);
    const inputs = (byCode.get(code)?.dependencies || []).filter((input) => codes.has(input));
    const value = inputs.length === 0 ? 0 : 1 + Math.max(...inputs.map(walk));
    visiting.delete(code);
    depth.set(code, value);
    return value;
  };
  for (const code of codes) walk(code);
  return [...codes].sort((a, b) => (depth.get(a) || 0) - (depth.get(b) || 0) || a.localeCompare(b));
}

function quarterScope(
  index: number,
  history: Array<Record<string, number | null>>,
  current: Record<string, number | null>,
): Scope {
  return {
    ref: (code) => current[code] ?? null,
    prior: (code) => (index === 0 ? null : history[index - 1]?.[code] ?? null),
    cumsum: (code) => sumOf([
      ...history.slice(0, index).map((row) => row[code] ?? null),
      current[code] ?? null,
    ]),
    trail: (code, periods) => {
      if (index + 1 < periods) return null;
      const values: Array<number | null> = [];
      for (let cursor = index - periods + 1; cursor <= index; cursor += 1) {
        values.push(cursor === index ? current[code] ?? null : history[cursor]?.[code] ?? null);
      }
      return values.some((value) => value == null) ? null : sumOf(values);
    },
    hasPrior: index > 0,
  };
}

function buildQuarters(
  periods: StatementPeriod[],
  attributes: StatementAttribute[],
  order: string[],
  asOf: string,
): StatementColumn[] {
  const byCode = new Map(attributes.map((attr) => [attr.code, attr]));
  const sorted = [...periods].filter((period) => period.end).sort((a, b) => a.end.localeCompare(b.end));
  const history: Array<Record<string, number | null>> = [];
  const built: StatementColumn[] = [];
  return sorted.map((period, index) => {
    const current: Record<string, number | null> = { ...period.values };
    const scope = quarterScope(index, history, current);
    for (const code of order) {
      const formula = byCode.get(code)?.formula;
      if (formula) current[code] = evaluate(formula, scope);
    }
    history.push(current);
    const end = day(period.end);
    const column: StatementColumn = {
      key: end,
      label: quarterLabel(end),
      sublabel: end <= asOf ? 'Actual' : 'Forecast',
      end,
      actual: end <= asOf,
      forecastStart: false,
      pinned: false,
      values: current,
      entityId: period.entityId,
      entityName: period.entityName,
      history: built.slice(),
    };
    built.push(column);
    return column;
  });
}

function markForecast(columns: StatementColumn[]): void {
  let seenActual = false;
  let seenForecast = false;
  for (const column of columns) {
    column.forecastStart = !column.actual && seenActual && !seenForecast;
    if (column.actual) seenActual = true;
    else seenForecast = true;
  }
}

interface TwelveMonths {
  window: StatementColumn[];
  before: StatementColumn | null;
  through: StatementColumn[];
  last: StatementColumn;
}

/** The actual quarters the twelve months add up, the quarter before them, and every quarter through the last. */
function twelveMonths(quarters: StatementColumn[]): TwelveMonths | null {
  const actuals = quarters.filter((column) => column.actual);
  const last = actuals[actuals.length - 1];
  if (!last) return null;
  const window = actuals.slice(-4);
  const before = [...quarters].reverse().find((column) => column.end < window[0].end) || null;
  return { window, before, through: quarters.filter((column) => column.end <= last.end), last };
}

function twelveMonthScope(months: TwelveMonths, values: Record<string, number | null>): Scope {
  const { window, before, through } = months;
  return {
    ref: (code) => values[code] ?? null,
    prior: (code) => before?.values[code] ?? null,
    cumsum: (code) => sumOf(through.map((column) => column.values[code] ?? null)),
    trail: (code, periods) => (window.length < periods ? null : sumOf(window.slice(-periods).map((column) => column.values[code] ?? null))),
    hasPrior: Boolean(before),
  };
}

function windowValues(
  months: TwelveMonths,
  attributes: StatementAttribute[],
  order: string[],
): Record<string, number | null> {
  const { window, last } = months;
  const values: Record<string, number | null> = {};
  for (const attr of attributes) {
    if (attr.formula && attr.rollup === 'NONE') continue;
    values[attr.code] = attr.rollup === 'SUM'
      ? sumOf(window.map((column) => column.values[attr.code] ?? null))
      : last.values[attr.code] ?? null;
  }
  const scope = twelveMonthScope(months, values);
  const byCode = new Map(attributes.map((attr) => [attr.code, attr]));
  for (const code of order) {
    const attr = byCode.get(code);
    if (!attr?.formula || attr.rollup !== 'NONE') continue;
    values[code] = evaluate(attr.formula, scope);
  }
  return values;
}

function pinnedColumn(quarters: StatementColumn[], attributes: StatementAttribute[], order: string[]): StatementColumn | null {
  const months = twelveMonths(quarters);
  if (!months) return null;
  const { last } = months;
  return {
    key: 'ltm',
    label: 'LTM',
    sublabel: '',
    end: last.end,
    actual: true,
    forecastStart: false,
    pinned: true,
    values: windowValues(months, attributes, order),
    entityId: last.entityId,
    entityName: last.entityName,
    window: months.window,
    before: months.before,
    history: months.through,
  };
}

function monthlyColumns(quarters: StatementColumn[], attributes: StatementAttribute[], asOf: string): StatementColumn[] {
  return quarters.flatMap((column) => [2, 1, 0].map((back) => {
    const end = addMonths(column.end, -back);
    const values: Record<string, number | null> = {};
    for (const attr of attributes) {
      const value = column.values[attr.code] ?? null;
      values[attr.code] = value == null || attr.rollup !== 'SUM' ? value : value / 3;
    }
    // A month of a forecast quarter is forecast, even once it has ended: it is a third of the forecast.
    const actual = column.actual && end <= asOf;
    return {
      key: end,
      label: monthLabel(end),
      sublabel: actual ? 'Actual' : 'Forecast',
      end,
      actual,
      forecastStart: false,
      pinned: false,
      values,
      entityId: column.entityId,
      entityName: column.entityName,
      quarter: column,
    };
  }));
}

export function projectStatementBook(
  periods: StatementPeriod[],
  attributes: StatementAttribute[],
  asOfDate: string,
  grain: 'quarter' | 'month' | 'statement',
): StatementProjection {
  const empty: StatementProjection = { columns: [], pinned: null, firstEnd: null, lastEnd: null, error: null };
  try {
    const order = derivedOrder(attributes);
    const asOf = day(asOfDate || '9999-12-31');
    const quarters = buildQuarters(periods, attributes, order, asOf);
    markForecast(quarters);
    const pinned = pinnedColumn(quarters, attributes, order);
    const columns = grain === 'month' ? monthlyColumns(quarters, attributes, asOf) : quarters;
    if (grain === 'month') markForecast(columns);
    return {
      columns: grain === 'statement' ? [] : columns,
      pinned,
      firstEnd: quarters[0]?.end || null,
      lastEnd: quarters[quarters.length - 1]?.end || null,
      error: null,
    };
  } catch (error) {
    return { ...empty, error: error instanceof Error ? error.message : 'Could not project statements' };
  }
}

/** One value a statement figure is worked out from. */
export interface StatementWorkingPart {
  label: string;
  sub?: string;
  /** The line the value is on. */
  code: string;
  value: number | null;
  /** The column the value sits in, when it is a figure of the statement book that can be opened in turn. */
  column?: StatementColumn;
}

/** How a statement figure is worked out: in words, and the values it comes from. */
export interface StatementWorking {
  formula: string;
  parts: StatementWorkingPart[];
  /** The parts add up to the figure. */
  sums: boolean;
}

function exprText(expr: StatementExpr, nameOf: (code: string) => string, nested = false): string {
  if ('const' in expr) return String(expr.const);
  if ('ref' in expr) return nameOf(expr.ref);
  if (expr.op === 'neg') return `minus ${exprText(expr.args[0], nameOf, true)}`;
  if (expr.op === 'prior') return `${exprText(expr.args[0], nameOf, true)}, prior period`;
  if (expr.op === 'cumsum') return `${exprText(expr.args[0], nameOf, true)}, to date`;
  if (expr.op === 'trail') return `${exprText(expr.args[0], nameOf, true)}, last ${expr.periods} quarters`;
  if (expr.op === 'when_prior') return exprText(expr.args[0], nameOf, nested);
  const [left, right] = expr.args as [StatementExpr, StatementExpr];
  const sign = expr.op === 'add' ? '+' : expr.op === 'sub' ? '−' : expr.op === 'mul' ? '×' : '÷';
  const text = `${exprText(left, nameOf, true)} ${sign} ${exprText(right, nameOf, true)}`;
  return nested ? `(${text})` : text;
}

/** The leaves of a formula, each once: a line, a line's prior period, its total to date, or its trailing total. */
function exprLeaves(expr: StatementExpr): StatementExpr[] {
  if ('const' in expr) return [];
  if ('ref' in expr) return [expr];
  if (expr.op === 'prior' || expr.op === 'cumsum' || expr.op === 'trail') return [expr];
  return expr.args.flatMap(exprLeaves);
}

function scopeOf(column: StatementColumn): Scope | null {
  if (column.pinned) {
    const window = column.window || [];
    const last = window[window.length - 1];
    if (!last) return null;
    return twelveMonthScope({ window, before: column.before || null, through: column.history || window, last }, column.values);
  }
  const history = column.history || [];
  return quarterScope(history.length, history.map((quarter) => quarter.values), column.values);
}

/**
 * How one figure of the statement book is worked out, the way the book works it out. Null when the
 * figure is a reported value as it stands: its sources are the period record's own.
 * - Twelve months: a flow line is the four actual quarters added up; a balance is the latest quarter's;
 *   a margin or ratio is its formula over the twelve-month figures.
 * - A month: a flow line is a third of its quarter.
 * - A calculated line: its formula over the same period's lines.
 */
export function statementWorking(
  attr: StatementAttribute,
  column: StatementColumn,
  attributes: StatementAttribute[],
): StatementWorking | null {
  const nameOf = (code: string) => attributes.find((item) => item.code === code)?.name || code;
  if (column.quarter) {
    if (attr.rollup === 'SUM') {
      const quarter = column.quarter;
      return {
        formula: `A month is shown as a third of its quarter: ${quarter.label} divided by 3.`,
        parts: [{ label: quarter.label, sub: quarter.actual ? 'Quarter, actual' : 'Quarter, forecast', code: attr.code, value: quarter.values[attr.code] ?? null, column: quarter }],
        sums: false,
      };
    }
    return statementWorking(attr, column.quarter, attributes);
  }
  if (column.pinned && column.window && !(attr.formula && attr.rollup === 'NONE')) {
    const window = column.window;
    const last = window[window.length - 1];
    if (!last) return null;
    if (attr.rollup === 'SUM') {
      const count = window.length;
      return {
        formula: count === 4
          ? `The twelve months to ${last.label}: the four actual quarters added up.`
          : `The ${count} actual quarter${count === 1 ? '' : 's'} on file to ${last.label}, added up. Fewer than four quarters are reported.`,
        parts: window.map((quarter) => ({ label: quarter.label, sub: 'Actual', code: attr.code, value: quarter.values[attr.code] ?? null, column: quarter })),
        sums: true,
      };
    }
    return {
      formula: `A balance, not a flow: the figure at the end of the latest actual quarter, ${last.label}.`,
      parts: [{ label: last.label, sub: 'Actual, end of quarter', code: attr.code, value: last.values[attr.code] ?? null, column: last }],
      sums: false,
    };
  }
  if (!attr.formula) return null;
  const formula = attr.formula;
  if ('op' in formula && formula.op === 'trail' && 'ref' in formula.args[0]) {
    // A trailing total: the quarters it adds up, each opening in turn.
    const code = formula.args[0].ref;
    const series = column.pinned ? column.window || [] : [...(column.history || []), column];
    const quarters = series.slice(-formula.periods);
    if (quarters.length < formula.periods) {
      return { formula: `${attr.name} = ${exprText(formula, nameOf)}. Fewer than ${formula.periods} quarters are on file, so there is no figure.`, parts: [], sums: false };
    }
    const last = quarters[quarters.length - 1];
    return {
      formula: `${attr.name} = ${nameOf(code)} for the ${formula.periods} quarters to ${last.label}, added up.`,
      parts: quarters.map((quarter) => ({ label: quarter.label, sub: `${nameOf(code)}, ${quarter.actual ? 'actual' : 'forecast'}`, code, value: quarter.values[code] ?? null, column: quarter })),
      sums: true,
    };
  }
  const scope = scopeOf(column);
  if (!scope) return null;
  const previous = column.pinned ? column.before || null : (column.history || [])[(column.history || []).length - 1] || null;
  const seen = new Set<string>();
  const parts: StatementWorkingPart[] = [];
  for (const leaf of exprLeaves(formula)) {
    const key = JSON.stringify(leaf);
    if (seen.has(key)) continue;
    seen.add(key);
    const code = 'ref' in leaf ? leaf.ref : 'args' in leaf && 'ref' in leaf.args[0] ? leaf.args[0].ref : null;
    if (!code) continue;
    const value = evaluate(leaf, scope);
    if ('ref' in leaf) {
      parts.push({ label: nameOf(code), sub: column.pinned ? 'Twelve months' : column.label, code, value, column });
    } else if ('op' in leaf && leaf.op === 'prior') {
      parts.push({ label: nameOf(code), sub: previous ? `Prior period, ${previous.label}` : 'Prior period', code, value, column: previous || undefined });
    } else {
      parts.push({ label: exprText(leaf, nameOf), code, value });
    }
  }
  return { formula: `${attr.name} = ${exprText(formula, nameOf)}.`, parts, sums: false };
}
