/**
 * The drill into one compliance result: what it is made of and what contributes.
 *
 * One explanation (compliance.explain_result) serves every rule. A simple rule
 * explains as one amount over the records it matched and a denominator; a rule
 * built from amounts (an overcollateralization test) explains as a statement of
 * amounts, each with its records. The rule says which layout through
 * metadata.drill_layout; without it, more than two amounts or an excess over a
 * cap is a REPORT and anything else a SUMMARY.
 */

export type DrillLayout = 'SUMMARY' | 'REPORT';

export interface DrillExcess {
  pct: number | null;
  pct_from: 'FIXED' | 'ATTRIBUTE';
  pct_attribute?: string;
  pct_attribute_name?: string;
  bucket?: number;
  bucket_count?: number;
  total?: number;
  total_count?: number;
  allowed?: number;
  excess_before_price?: number;
  price_attribute?: string;
  price_attribute_name?: string;
  avg_price?: number;
  price_factor?: number;
  excess: number | null;
}

export interface DrillLine {
  side: 'NUMERATOR' | 'DENOMINATOR';
  order?: number;
  label: string;
  kind?: string;
  sign: number;
  counted: boolean;
  /** A term the score showed and did not count, with no line of its own. */
  memo?: boolean;
  /** False when the rule changed after the score and the score has no total for this line. */
  scored?: boolean;
  required?: boolean;
  attribute_code?: string;
  attribute_name?: string;
  weight_attribute_code?: string;
  weight_attribute_name?: string;
  transform?: string;
  is_formula?: boolean;
  base_domain_code?: string;
  group_attribute_code?: string;
  group_attribute_name?: string;
  /** Simple denominators: CONSTANT, SAME_GROUP or ANCHOR_TOTAL; and BASE, GROUP or ANCHOR. */
  scope?: string;
  source?: string;
  constant?: number;
  value?: number;
  contribution?: number;
  record_count?: number;
  has_records: boolean;
  excess?: DrillExcess;
}

export interface DrillLimit {
  from: 'LINE' | 'ATTRIBUTE' | string;
  order?: number;
  label?: string;
  kind?: string;
  attribute_code?: string;
  attribute_name?: string;
  soft_factor?: number;
  direction?: 'MIN' | 'MAX' | string;
  hard?: number;
  soft?: number;
  source?: string;
}

export interface DrillCushion {
  value: number;
  numerator?: number;
  numerator_at_limit?: number;
  denominator?: number;
  denominator_at_limit?: number;
}

export interface DrillExplanation {
  result_id: string;
  rule: { id: string; code: string; name: string; category?: string; description?: string };
  version: { id: string; number: number; unit?: string; direction?: string; transform?: string; value_format?: string };
  anchor: { entity_id: string; entity_code?: string | null; entity_name?: string | null; domain_code?: string | null };
  anchor_entity_id: string;
  anchor_domain_code?: string;
  group?: string;
  rank?: number;
  as_of_date: string;
  knowledge_date?: string;
  source_scope?: string;
  scenario_code?: string;
  evaluated_at?: string;
  status: string;
  numerator?: number;
  denominator?: number;
  computed?: number;
  breach?: number;
  unit_multiplier: number;
  /** A rule with logic of its own, and the figures it stored. */
  logic?: string;
  working?: Record<string, number>;
  shape: 'LINES' | 'SIMPLE';
  layout: DrillLayout;
  lines: DrillLine[];
  limit: DrillLimit;
  cushion?: DrillCushion;
}

export interface DrillRecord {
  entityId: string;
  entityCode: string;
  entityName?: string | null;
  domainCode?: string | null;
  subjectId?: string | null;
  subjectCode?: string | null;
  subjectName?: string | null;
  subjectDomainCode?: string | null;
  attributeCode?: string | null;
  value?: number | null;
  weight?: number | null;
  contribution?: number | null;
  sharePercent?: number | null;
}

export interface DrillRecords {
  total: number;
  contributionTotal?: number | null;
  rows: DrillRecord[];
}

export const STATUS_LABEL: Record<string, string> = {
  PASS: 'Pass',
  SOFT_BREACH: 'Watch',
  HARD_BREACH: 'Breach',
  NO_DATA: 'No data',
  ERROR: 'Error',
};

export function statusTone(status: string) {
  if (status === 'PASS') return 'ok';
  if (status === 'SOFT_BREACH') return 'near';
  if (status === 'HARD_BREACH') return 'breach';
  return 'na';
}

export const KIND_WORD: Record<string, string> = {
  SUM: 'Sum',
  COUNT: 'Count',
  COUNT_DISTINCT: 'Count',
  MIN: 'Lowest',
  MAX: 'Highest',
  AVG: 'Average',
  VALUE: 'Value',
  WAVG: 'Weighted average',
  EXCESS_OVER_PCT: 'Excess over a cap',
};

export function lineKey(line: Pick<DrillLine, 'side' | 'order' | 'label'>) {
  return `${line.side}:${line.order ?? line.label}`;
}

/** An amount, in the amount's own units: no currency is assumed. */
export function amount(value: number | null | undefined, kind?: string) {
  if (value == null || !Number.isFinite(value)) return '—';
  if (kind === 'COUNT' || kind === 'COUNT_DISTINCT') return Math.round(value).toLocaleString('en-US');
  const digits = Math.abs(value) >= 1000 ? 0 : 2;
  return value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function signed(value: number | null | undefined, sign: number, kind?: string) {
  if (value == null) return '—';
  return sign < 0 ? `− ${amount(value, kind)}` : amount(value, kind);
}

export function pct(value: number | null | undefined, digits = 2) {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toLocaleString('en-US', { maximumFractionDigits: digits })}%`;
}

const FORMAT_SUFFIX: Record<string, string> = { MONTHS: ' months', SCORE: '', YEARS: ' years', BPS: ' bps' };

/** The result, or a limit, in the rule's unit. */
export function measure(x: Pick<DrillExplanation, 'version'>, value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—';
  const unit = x.version.unit;
  if (unit === 'PERCENTAGE') return pct(value);
  if (unit === 'COUNT') return Math.round(value).toLocaleString('en-US');
  if (unit === 'CURRENCY') return value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  return `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}${FORMAT_SUFFIX[x.version.value_format || ''] ?? ''}`;
}

/**
 * A numerator record's part of the result, in the result's unit: its contribution over the
 * numerator, times the result. The parts of every record of the numerator add up to the result
 * (a 10.66% test, not 100%). Null where that does not hold: a denominator or limit line, a line
 * not counted, a rule with logic of its own or a transform, or no numerator to divide by.
 */
export function resultPart(x: Pick<DrillExplanation, 'numerator' | 'computed' | 'logic' | 'version'>, line: Pick<DrillLine, 'side' | 'counted'>, contribution: number | null | undefined) {
  if (line.side !== 'NUMERATOR' || line.counted === false || x.logic) return null;
  if (x.version.transform && x.version.transform !== 'NONE') return null;
  if (contribution == null || x.computed == null || !x.numerator || !Number.isFinite(contribution) || !Number.isFinite(x.computed)) return null;
  return (contribution * x.computed) / x.numerator;
}

/** A difference of two results: points for a percentage. */
export function measureGap(x: Pick<DrillExplanation, 'version'>, value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—';
  if (x.version.unit === 'PERCENTAGE') return `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} pts`;
  return measure(x, value);
}

export function directionWord(direction?: string | null) {
  return direction === 'MIN' ? 'At least' : 'At most';
}

export function limitText(x: DrillExplanation) {
  const { hard, soft, direction } = x.limit;
  if (hard == null && soft == null) return 'No limit';
  const parts = [];
  if (hard != null) parts.push(`${directionWord(direction)} ${measure(x, hard)}`);
  if (soft != null) parts.push(`watch ${direction === 'MIN' ? 'below' : 'above'} ${measure(x, soft)}`);
  return parts.join(', ');
}

export function limitSourceText(x: DrillExplanation) {
  const l = x.limit;
  if (l.from === 'LINE') return `Read from ${l.attribute_name || l.label || 'a related record'}${l.kind && l.kind !== 'VALUE' ? ` (${(KIND_WORD[l.kind] || l.kind).toLowerCase()})` : ''} on a related record.`;
  if (l.from === 'ATTRIBUTE') return `Read from ${l.attribute_name || l.attribute_code} on ${x.anchor.entity_name || 'the record'}${l.soft_factor != null ? `; the watch level is ${pct(l.soft_factor * 100, 0)} of it` : ''}.`;
  if (l.source === 'THRESHOLD' || l.source === 'FUND' || l.from === 'THRESHOLD') return "This record's limit for the rule, set on the Compliance Results tab.";
  if (l.source === 'PREVIEW') return "The rule's preview limit, read only when trying the rule.";
  return 'Set on the rule, before every limit was set on the record.';
}

/** The distance to the limit in the rule's unit, negative past it. */
export function headroom(x: DrillExplanation) {
  return x.cushion?.value ?? null;
}

export function sideLines(x: DrillExplanation, side: DrillLine['side']) {
  return x.lines.filter((line) => line.side === side);
}

export function hasDenominator(x: DrillExplanation) {
  return x.lines.some((line) => line.side === 'DENOMINATOR');
}

export function sideTitle(x: DrillExplanation, side: DrillLine['side']) {
  if (side === 'DENOMINATOR') return 'Divided by';
  return hasDenominator(x) ? 'Numerator' : 'Amount';
}

/** How a simple denominator is found, in words. */
export function denominatorWords(x: DrillExplanation, line: DrillLine) {
  const name = line.attribute_name || line.attribute_code || 'the denominator';
  if (line.scope === 'CONSTANT') return `A fixed number on the rule, ${amount(line.constant ?? line.value)}.`;
  if (line.source === 'ANCHOR') return `${name} on ${x.anchor.entity_name || 'the record'} the result is for.`;
  if (line.scope === 'ANCHOR_TOTAL') return `${name} added up over every record the rule reads for ${x.anchor.entity_name || 'the record'}, not only this group.`;
  return `${name} added up over the records of this ${x.group ? 'group' : 'result'}.`;
}

/** How one amount is worked out, in words. */
export function lineWords(x: DrillExplanation, line: DrillLine) {
  if (line.memo) return 'Shown for context. It is not counted in the result.';
  if (line.side === 'DENOMINATOR' && x.shape === 'SIMPLE') return denominatorWords(x, line);
  const attr = line.attribute_name || line.attribute_code || 'a formula';
  const of = x.shape === 'SIMPLE'
    ? `the ${(line.base_domain_code || 'record').toLowerCase().replace(/_/g, ' ')} records the rule matched${x.group ? ` in ${x.group}` : ''}`
    : 'the records this line selects';
  const sign = line.sign < 0 ? ' It is taken away.' : '';
  switch (line.kind) {
    case 'COUNT':
    case 'COUNT_DISTINCT': return `The number of ${of} with ${attr}.${sign}`;
    case 'WAVG': return `${attr} averaged over ${of}, each weighted by ${line.weight_attribute_name || line.weight_attribute_code || 'its weight'}.${sign}`;
    case 'EXCESS_OVER_PCT': return `How far ${attr} of ${of} goes over its cap, as a share of the total the cap is measured on${line.excess?.price_attribute ? ', reduced to market value' : ''}.${sign}`;
    case 'MIN': return `The lowest ${attr} of ${of}.${sign}`;
    case 'MAX': return `The highest ${attr} of ${of}.${sign}`;
    case 'AVG': return `${attr} averaged over ${of}.${sign}`;
    case 'VALUE': return `${attr} of ${of}.${sign}`;
    default: return `${attr} added up over ${of}.${sign}`;
  }
}

export function resultWords(x: DrillExplanation) {
  const transform = x.version.transform && x.version.transform !== 'NONE' ? ` The rule then applies ${x.version.transform.replace(/_/g, ' ').toLowerCase()}.` : '';
  if (!hasDenominator(x)) return `The amount itself.${transform}`;
  return x.version.unit === 'PERCENTAGE'
    ? `The numerator over the denominator, times 100.${transform}`
    : `The numerator over the denominator.${transform}`;
}

/** Whether a line's records add up to the total the score stored. */
export function reconciles(line: DrillLine, records: DrillRecords | undefined) {
  if (!records || line.contribution == null || records.contributionTotal == null) return null;
  if (line.kind === 'WAVG') {
    // A weighted average's records add to the average itself.
    return Math.abs(records.contributionTotal - (line.value ?? 0)) <= Math.max(1e-6, Math.abs(line.value ?? 0) * 1e-9);
  }
  if (line.kind !== 'SUM' && line.kind !== 'COUNT') return null;
  return Math.abs(records.contributionTotal - line.contribution) <= Math.max(0.5, Math.abs(line.contribution) * 1e-9);
}

/** Show the records table for a line? A simple denominator has none. */
export function lineHasRecords(line: DrillLine) {
  return line.has_records && !line.memo && line.scored !== false;
}

/** The drill as the assistant reads it: the same figures the drill draws. */
export function drillStory(x: DrillExplanation, records: Record<string, DrillRecords | undefined>) {
  const recordName = (row: DrillRecord) => row.subjectName ? `${row.entityName || row.entityCode} (${row.subjectName})` : (row.entityName || row.entityCode);
  return {
    test: x.rule.name,
    for: x.anchor.entity_name || x.anchor.entity_code,
    group: x.group ?? null,
    asOfDate: x.as_of_date,
    scoredAt: x.evaluated_at ?? null,
    proForma: x.scenario_code ?? null,
    status: STATUS_LABEL[x.status] || x.status,
    value: measure(x, x.computed),
    limit: limitText(x),
    limitSource: limitSourceText(x),
    headroom: measureGap(x, headroom(x)),
    numerator: x.numerator ?? null,
    denominator: x.denominator ?? null,
    numeratorCushion: x.cushion?.numerator ?? null,
    denominatorCushion: x.cushion?.denominator ?? null,
    layout: x.layout,
    ruleLogic: x.logic ?? null,
    working: x.working ?? null,
    amounts: x.lines.map((line) => {
      const rows = records[lineKey(line)];
      return {
        side: line.side === 'NUMERATOR' ? 'numerator' : 'denominator',
        line: line.label,
        how: lineWords(x, line),
        counted: line.counted,
        amount: line.value ?? null,
        contribution: line.counted ? line.contribution ?? null : null,
        excess: line.excess ? {
          bucket: line.excess.bucket ?? null,
          measuredOn: line.excess.total ?? null,
          capPct: line.excess.pct,
          allowed: line.excess.allowed ?? null,
          excessBeforeMarketValue: line.excess.excess_before_price ?? null,
          averagePrice: line.excess.avg_price ?? null,
          haircut: line.excess.excess,
        } : undefined,
        records: rows ? rows.total : undefined,
        topRecords: rows ? rows.rows.slice(0, 10).map((row) => {
          const part = resultPart(x, line, row.contribution ?? row.value);
          return part != null
            ? { record: recordName(row), value: row.value ?? null, weight: row.weight ?? undefined, contribution: row.contribution ?? null, partOfResult: Number(part.toFixed(4)) }
            : { record: recordName(row), value: row.value ?? null, weight: row.weight ?? undefined, contribution: row.contribution ?? null, sharePct: row.sharePercent == null ? null : Number(row.sharePercent.toFixed(2)) };
        }) : undefined,
        recordsAddUp: rows ? reconciles(line, rows) : undefined,
      };
    }),
  };
}

export const DRILL_HOW_TO_READ = 'One compliance result taken apart. value is the result in the rule\'s unit; limit says at most or at least; headroom is the distance to the limit (points for a percentage), negative past it. numeratorCushion is how far the numerator may move before the result reaches the limit (for an at-least test, how much it may fall), and denominatorCushion the same for the denominator. amounts are the lines the evaluator scored, in order: contribution is signed, a line that is not counted is shown for context only. For an excess over a cap, the haircut is bucket less capPct of measuredOn, times one less averagePrice over 100 when it is reduced to market value. topRecords are the largest records of a line whose records have been opened; on the numerator, partOfResult is a record\'s part of the result in the result\'s unit (its contribution over the numerator, times the result), so the parts add up to the result; on other lines sharePct is its share of the line; recordsAddUp says whether they add to the scored amount at the result\'s dates. proForma names the hypothetical trade the result was scored with. ruleLogic names logic of its own; working is the figures it stored, and its records then need not add up to the numerator.';

/** A stored figure's key, in words: book_coverage is "Book coverage". */
export function words(key: string) {
  const text = key.replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
