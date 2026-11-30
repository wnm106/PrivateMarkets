/**
 * The deal record's Collateral and Borrowing base tabs, as figures.
 *
 * Collateral: a deal names the collateral entity type it lends against (DEAL_COLLATERAL_TYPE).
 * Each attribute of that type says how the pool adds up (aggregation_type): SUM for balances
 * and counts, WEIGHTED_AVG for rates, scores and terms (weighted by weight_attribute_code). A
 * field with a fixed list of values is a stratum. Nothing here names a collateral type.
 *
 * Borrowing base: the tests are compliance rules anchored on the deal, scored by
 * compliance.evaluate_rule. This module only reads their stored results. The headline rule
 * (rule metadata borrowing_base = ADVANCE_RATE) tests loans outstanding over net eligible
 * collateral against the deal's advance rate, so the borrowing base is the net eligible
 * collateral times that rate.
 */

export interface CollateralAttr {
  code: string;
  name: string;
  dataType: string;
  description?: string | null;
  section?: string | null;
  group?: number | null;
  aggregation?: string | null;
  weight?: string | null;
  listValues: string[];
}

export interface CollateralRecord {
  id: string;
  code: string;
  name: string;
  values: Record<string, string>;
}

const NUMERIC = new Set(['NUMBER', 'INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE']);

export function isNumeric(attr: CollateralAttr): boolean {
  return NUMERIC.has(attr.dataType);
}

/** A number from a stored value, or null when it holds none. */
export function numberOf(text: string | null | undefined): number | null {
  if (text == null) return null;
  const cleaned = String(text).replace(/[$,%\s]/g, '');
  if (cleaned === '') return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** The collateral fields in the order the type lays them out. */
export function poolColumns(attrs: CollateralAttr[]): CollateralAttr[] {
  return [...attrs].sort((a, b) => (a.group ?? 999) - (b.group ?? 999) || a.name.localeCompare(b.name));
}

/** The balance the pool is measured by: its first summed money field. */
export function primaryBalance(attrs: CollateralAttr[]): CollateralAttr | null {
  return poolColumns(attrs).find((attr) => attr.aggregation === 'SUM' && attr.dataType === 'CURRENCY') || null;
}

/** Fields with a fixed list of values: the pool is broken down by each. */
export function strataFields(attrs: CollateralAttr[]): CollateralAttr[] {
  return poolColumns(attrs).filter((attr) => !isNumeric(attr) && attr.listValues.length > 0);
}

export interface PoolFigure {
  attr: CollateralAttr;
  kind: 'SUM' | 'WEIGHTED_AVG';
  value: number | null;
  /** Records that hold a value (and, for an average, a weight). */
  counted: number;
  weightName?: string;
}

/** The pool's totals and weighted averages, as each field says it adds up. */
export function poolFigures(attrs: CollateralAttr[], records: CollateralRecord[]): PoolFigure[] {
  const byCode = new Map(attrs.map((attr) => [attr.code, attr]));
  const out: PoolFigure[] = [];
  for (const attr of poolColumns(attrs)) {
    if (!isNumeric(attr)) continue;
    if (attr.aggregation === 'SUM') {
      let sum = 0;
      let counted = 0;
      for (const record of records) {
        const value = numberOf(record.values[attr.code]);
        if (value == null) continue;
        sum += value;
        counted += 1;
      }
      out.push({ attr, kind: 'SUM', value: counted ? sum : null, counted });
    } else if (attr.aggregation === 'WEIGHTED_AVG' && attr.weight) {
      let weighted = 0;
      let weights = 0;
      let counted = 0;
      for (const record of records) {
        const value = numberOf(record.values[attr.code]);
        const weight = numberOf(record.values[attr.weight]);
        if (value == null || weight == null || weight === 0) continue;
        weighted += value * weight;
        weights += weight;
        counted += 1;
      }
      out.push({ attr, kind: 'WEIGHTED_AVG', value: weights ? weighted / weights : null, counted, weightName: byCode.get(attr.weight)?.name || attr.weight });
    }
  }
  return out;
}

export interface Stratum {
  value: string;
  count: number;
  balance: number;
  /** Percent of the pool's balance. */
  share: number;
  ids: string[];
}

/** The pool's balance by each value of one field, largest first. Values with nothing are left out. */
export function strata(field: CollateralAttr, balance: CollateralAttr, records: CollateralRecord[]): Stratum[] {
  const groups = new Map<string, Stratum>();
  let total = 0;
  for (const record of records) {
    const key = (record.values[field.code] || '').trim() || 'Not recorded';
    const amount = numberOf(record.values[balance.code]) || 0;
    total += amount;
    const group = groups.get(key) || { value: key, count: 0, balance: 0, share: 0, ids: [] };
    group.count += 1;
    group.balance += amount;
    group.ids.push(record.id);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, share: total ? (group.balance / total) * 100 : 0 }))
    .sort((a, b) => b.balance - a.balance || a.value.localeCompare(b.value));
}

/** Records largest balance first, so a capped list still shows what matters most. */
export function byBalance(records: CollateralRecord[], balance: CollateralAttr | null): CollateralRecord[] {
  if (!balance) return [...records].sort((a, b) => a.name.localeCompare(b.name));
  return [...records].sort((a, b) => (numberOf(b.values[balance.code]) || 0) - (numberOf(a.values[balance.code]) || 0) || a.name.localeCompare(b.name));
}

// ---------- formatting ----------

export function money(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function percent(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

/** One collateral value as the tape shows it. */
export function formatAttr(attr: CollateralAttr, raw: string | null | undefined): string {
  const text = raw == null ? '' : String(raw).trim();
  if (!text) return '—';
  const value = numberOf(text);
  if (value == null || !isNumeric(attr)) return text;
  if (attr.dataType === 'CURRENCY') return money(value);
  if (attr.dataType === 'PERCENTAGE') return percent(value, 2);
  if (attr.dataType === 'INTEGER') return Math.round(value).toLocaleString('en-US');
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** A pool figure: a total as money or a count, an average to one decimal. */
export function formatFigure(figure: PoolFigure): string {
  if (figure.value == null) return '—';
  if (figure.attr.dataType === 'CURRENCY') return money(figure.value);
  if (figure.attr.dataType === 'PERCENTAGE') return percent(figure.value, 2);
  if (figure.kind === 'SUM') return Math.round(figure.value).toLocaleString('en-US');
  return figure.value.toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: figure.attr.dataType === 'INTEGER' ? 0 : 1 });
}

// ---------- borrowing base ----------

export interface BbRule {
  id: string;
  code: string;
  name: string;
  category: string;
  description?: string | null;
  metadata: Record<string, unknown>;
  unit: string;
  direction: string;
  versionMetadata: Record<string, unknown>;
}

export interface BbResult {
  id: string;
  runId: string;
  ruleId: string;
  group: string | null;
  numerator: number | null;
  denominator: number | null;
  computed: number | null;
  soft: number | null;
  hard: number | null;
  status: string;
  contributingCount: number;
  asOfDate: string;
  evaluatedAt: string;
  detail: Record<string, unknown> | null;
}

export type Tone = 'ok' | 'near' | 'breach' | 'na';

export const STATUS_LABEL: Record<string, string> = {
  PASS: 'Pass',
  SOFT_BREACH: 'Watch',
  HARD_BREACH: 'Breach',
  NO_DATA: 'No data',
};

export function toneOf(status: string): Tone {
  if (status === 'PASS') return 'ok';
  if (status === 'SOFT_BREACH') return 'near';
  if (status === 'HARD_BREACH') return 'breach';
  return 'na';
}

const SEVERITY: Record<string, number> = { HARD_BREACH: 3, SOFT_BREACH: 2, NO_DATA: 1, PASS: 0 };

export function worstStatus(statuses: string[]): string {
  return statuses.reduce((worst, status) => ((SEVERITY[status] ?? 1) > (SEVERITY[worst] ?? 1) ? status : worst), statuses.length ? 'PASS' : 'NO_DATA');
}

/** Each rule's results from its newest run for the as-of date. */
export function latestRun(results: BbResult[], asOfDate: string): Map<string, BbResult[]> {
  const newest = new Map<string, { runId: string; at: string }>();
  for (const result of results) {
    if (result.asOfDate.slice(0, 10) !== asOfDate) continue;
    const seen = newest.get(result.ruleId);
    if (!seen || result.evaluatedAt > seen.at) newest.set(result.ruleId, { runId: result.runId, at: result.evaluatedAt });
  }
  const out = new Map<string, BbResult[]>();
  for (const result of results) {
    if (newest.get(result.ruleId)?.runId !== result.runId) continue;
    out.set(result.ruleId, [...(out.get(result.ruleId) || []), result]);
  }
  return out;
}

export function isHeadline(rule: BbRule): boolean {
  return rule.metadata.borrowing_base === 'ADVANCE_RATE';
}

export interface Term {
  side: string;
  label: string;
  value: number | null;
  sign: number;
  /** What the term adds to its side: its value times its sign. */
  contribution: number;
  /** Shown for context and not counted (sign 0). */
  memo: boolean;
}

export function termsOf(result: BbResult): Term[] {
  const raw = Array.isArray(result.detail?.terms) ? (result.detail?.terms as Array<Record<string, unknown>>) : [];
  return raw.map((term) => {
    const value = typeof term.value === 'number' ? term.value : numberOf(term.value as string);
    const sign = typeof term.sign === 'number' ? term.sign : numberOf(term.sign as string) ?? 1;
    return { side: String(term.side || ''), label: String(term.label || ''), value, sign, contribution: (value || 0) * sign, memo: sign === 0 };
  });
}

export interface Headline {
  status: string;
  outstanding: number | null;
  netEligible: number | null;
  advanceRate: number | null;
  watchRate: number | null;
  effectiveRate: number | null;
  borrowingBase: number | null;
  availability: number | null;
  /** The pool before eligibility, when the rule shows it (a memo term). */
  pool: number | null;
  /** The pool less what is counted as eligible, when the pool is shown. */
  notEligible: number | null;
  terms: Term[];
}

/** The advance test read as a borrowing base. */
export function headline(result: BbResult): Headline {
  const terms = termsOf(result);
  const den = terms.filter((term) => term.side === 'denominator');
  const memo = den.find((term) => term.memo);
  const added = den.filter((term) => !term.memo && term.sign > 0).reduce((sum, term) => sum + term.contribution, 0);
  const rate = result.hard;
  const base = result.denominator != null && rate != null ? result.denominator * (rate / 100) : null;
  return {
    status: result.status,
    outstanding: result.numerator,
    netEligible: result.denominator,
    advanceRate: rate,
    watchRate: result.soft,
    effectiveRate: result.computed,
    borrowingBase: base,
    availability: base != null && result.numerator != null ? base - result.numerator : null,
    pool: memo?.value ?? null,
    notEligible: memo?.value != null ? memo.value - added : null,
    terms: den,
  };
}

export interface TestLine {
  rule: BbRule;
  status: string;
  /** The result that decides the line: the one result, or the group closest to its limit. */
  lead: BbResult | null;
  groups: BbResult[];
  /** How far the lead is from its hard limit, in the rule's unit. Negative is past it. */
  headroom: number | null;
}

export function headroomOf(result: BbResult, direction: string): number | null {
  if (result.computed == null || result.hard == null) return null;
  return direction === 'MIN' ? result.computed - result.hard : result.hard - result.computed;
}

export function testLine(rule: BbRule, results: BbResult[]): TestLine {
  const groups = [...results].sort((a, b) => {
    const ha = headroomOf(a, rule.direction);
    const hb = headroomOf(b, rule.direction);
    if (ha == null) return 1;
    if (hb == null) return -1;
    return ha - hb;
  });
  const lead = groups[0] || null;
  return {
    rule,
    status: worstStatus(results.map((result) => result.status)),
    lead,
    groups,
    headroom: lead ? headroomOf(lead, rule.direction) : null,
  };
}

/** A rule's measure in its unit, with the rule's own display format when it has one. */
export function formatMeasure(rule: Pick<BbRule, 'unit' | 'versionMetadata'> & { metadata?: Record<string, unknown> }, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const format = String(rule.versionMetadata.value_format || rule.metadata?.value_format || '');
  if (format === 'MONTHS') return `${value.toFixed(1)} mo`;
  if (format === 'SCORE') return Math.round(value).toString();
  if (rule.unit === 'PERCENTAGE') return percent(value, 1);
  if (rule.unit === 'CURRENCY') return money(value);
  if (rule.unit === 'COUNT') return Math.round(value).toLocaleString('en-US');
  return value.toFixed(2);
}

export function limitText(rule: BbRule, result: BbResult | null): string {
  if (!result || result.hard == null) return '—';
  return `${rule.direction === 'MIN' ? 'at least' : 'at most'} ${formatMeasure(rule, result.hard)}`;
}

/** Tests ordered for reading: breaches first, then watches, then the rest, each by name. */
export function orderTests(lines: TestLine[]): TestLine[] {
  return [...lines].sort((a, b) => (SEVERITY[b.status] ?? 1) - (SEVERITY[a.status] ?? 1) || a.rule.name.localeCompare(b.rule.name));
}
