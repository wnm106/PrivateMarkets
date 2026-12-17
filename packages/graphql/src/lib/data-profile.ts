/**
 * The data profile: what looks wrong in data that no rule measures.
 *
 * The data quality reviewer used to see only values failing an active rule and
 * required values that are missing. This reads every attribute of one record
 * type, as one read of its records hands it over, and returns findings: values
 * far outside their spread, off the shape or list nearly every other value
 * takes, dates out of range, moves since an earlier date far larger than peers
 * made, and values that go together on records of one kind but not on these
 * (a fixed-rate security with a floating spread). Industry norms are checked by
 * the rule interpreter itself (dq_rule_preview); normFinding turns what it
 * found into a finding of the same shape.
 *
 * Pure: the job worker reads the values (packages/mcp-server/src/tools/dq-profile-tools.ts)
 * and stores what this returns. docs/DATA_PATTERNS.md has the thresholds in words.
 */
import { quantile, shapeOf } from './attribute-profile';
import { valueHash } from './dq-review-plan';

export type FindingKind =
  | 'OUTLIER'
  | 'NEGATIVE'
  | 'OFF_SHAPE'
  | 'RARE_VALUE'
  | 'DATE_RANGE'
  | 'JUMP'
  | 'GOES_WITH'
  | 'MISSING_WITH'
  | 'NORM'
  | 'UNMEASURED';

export interface ProfileAttribute {
  code: string;
  name: string;
  dataType: string;
  /** The attribute's value changes over time (a mark, a balance), so moves between dates mean something. */
  timeVarying: boolean;
  required: boolean;
  /** Worked out from other values: never a cause, so it is not tested as one. */
  derived: boolean;
  /** Compliance rules, calculations, reports and identifiers that read it. */
  usedBy: number;
  readBy: string[];
}

export interface ProfileRecord {
  id: string;
  code: string;
  name: string;
  /** The winning value as text, by attribute code. A missing value is absent or null. */
  values: Record<string, string | null | undefined>;
  /** The value at the earlier date, for attributes that change over time. */
  previous?: Record<string, string | null | undefined>;
}

export interface ProfileRule {
  expression: string;
  attributeCode: string | null;
  domainCode: string | null;
}

export interface FindingMember {
  id: string;
  code: string;
  name: string;
  /** The value that makes the record part of the finding. */
  value: string | null;
  /** The other value it is read with: the kind of record, or the earlier value. */
  with?: string | null;
}

export interface Finding {
  /** Stable across profiles: kind, type, attribute(s) and the kind of record. */
  key: string;
  kind: FindingKind;
  domainCode: string;
  attributeCode: string | null;
  otherAttributeCode: string | null;
  /** A short title: "Fixed-rate securities rarely have Spread". */
  label: string;
  /** One or two sentences for a business reader, with the numbers. */
  summary: string;
  evidence: Record<string, unknown>;
  /** A rule expression (TRUE for a failing record) that would catch it, when one can be written today. */
  expression: string | null;
  records: number;
  population: number;
  /** 0 to 100: how sure the pattern is and how much reads the values. Findings are ranked by it. */
  strength: number;
  members: FindingMember[];
  fingerprint: string;
}

export interface TypeCoverage {
  domainCode: string;
  records: number;
  /** Attributes with at least one value. */
  attributes: number;
  /** Of those, with an active rule or a required flag. */
  measured: number;
  unmeasured: number;
  findings: number;
  /** The unmeasured attributes, most read first. */
  unmeasuredAttributes: Array<{ code: string; name: string; populated: number; usedBy: number }>;
}

export interface ProfileTypeInput {
  domainCode: string;
  asOf: string;
  compareTo?: string | null;
  attributes: ProfileAttribute[];
  records: ProfileRecord[];
  /** Active rules that check this client's records. */
  rules: ProfileRule[];
}

/** The fewest values an attribute needs before its spread, shapes or lists say anything. */
export const MIN_POPULATED = 20;
/** The fewest records of one kind before what they usually have says anything. */
export const MIN_KIND = 10;
/** Records a finding keeps, for the reviewer and the screen. */
export const MEMBERS_KEPT = 200;
/** Findings kept per record type, strongest first. */
export const FINDINGS_PER_TYPE = 60;

const NUMERIC = new Set(['NUMBER', 'DECIMAL', 'INTEGER', 'CURRENCY', 'PERCENTAGE']);
const DATES = new Set(['DATE', 'TIMESTAMP']);
const CATEGORICAL = new Set(['BOOLEAN', 'REFERENCE_LIST']);
const SKIPPED = new Set(['JSON', 'REFERENCE']);

function text(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

function numberOf(value: string | null | undefined): number | null {
  const raw = text(value);
  if (raw === null) return null;
  const cleaned = raw.replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateOf(value: string | null | undefined): string | null {
  const raw = text(value);
  return raw && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
}

/** Four significant figures, so a bound reads like a person wrote it. */
export function tidy(value: number): number {
  if (value === 0 || !Number.isFinite(value)) return value;
  return Number(value.toPrecision(4));
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

function percent(share: number): string {
  const value = share * 100;
  return `${value >= 10 || value === 0 ? Math.round(value) : Math.round(value * 10) / 10}%`;
}

function quote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** The regular expression a shape stands for: "AA9999" is ^[A-Za-z]{2}[0-9]{4}$. */
export function shapePattern(shape: string): string {
  let out = '';
  let index = 0;
  while (index < shape.length) {
    const char = shape[index];
    let run = 1;
    while (shape[index + run] === char) run += 1;
    const piece = char === 'A' ? '[A-Za-z]' : char === '9' ? '[0-9]' : char.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
    out += run > 1 ? `${piece}{${run}}` : piece;
    index += run;
  }
  return `^${out}$`;
}

/** Which attributes an active rule already checks on this type, and which pairs a rule reads together. */
export function ruledAttributes(rules: readonly ProfileRule[], domainCode: string, codes: readonly string[]) {
  const single = new Set<string>();
  const pairs = new Set<string>();
  const known = codes.map((code) => code.toUpperCase());
  for (const rule of rules) {
    if (rule.domainCode && rule.domainCode.toUpperCase() !== domainCode.toUpperCase()) continue;
    const words = new Set(String(rule.expression || '').toUpperCase().match(/[A-Z_][A-Z0-9_]*/g) || []);
    const named = known.filter((code) => words.has(code));
    if (rule.attributeCode) named.push(rule.attributeCode.toUpperCase());
    for (const code of named) single.add(code);
    for (const first of named) for (const second of named) if (first !== second) pairs.add(`${first}|${second}`);
  }
  return { single, pairs };
}

function usageWeight(attribute: ProfileAttribute | undefined): number {
  return 0.6 + 0.4 * (Math.min(attribute?.usedBy ?? 0, 5) / 5);
}

function fingerprintOf(kind: string, members: readonly FindingMember[], records: number, extra = ''): string {
  const body = members.map((member) => `${member.id}=${member.value ?? ''}`).sort().join(';');
  return valueHash(`${kind}|${records}|${extra}|${body}`);
}

function finding(input: Omit<Finding, 'fingerprint' | 'members' | 'strength'> & { members: FindingMember[]; strength: number }): Finding {
  const members = input.members.slice(0, MEMBERS_KEPT);
  return {
    ...input,
    key: input.key.toUpperCase(),
    strength: Math.round(Math.max(0, Math.min(100, input.strength)) * 100) / 100,
    members,
    fingerprint: fingerprintOf(input.kind, input.members, input.records, input.expression ?? ''),
  };
}

function member(record: ProfileRecord, value: string | null, withValue?: string | null): FindingMember {
  return { id: record.id, code: record.code, name: record.name, value, ...(withValue !== undefined ? { with: withValue } : {}) };
}

interface Column {
  attribute: ProfileAttribute;
  populated: Array<{ record: ProfileRecord; raw: string }>;
}

function columnsOf(input: ProfileTypeInput): Column[] {
  return input.attributes
    .filter((attribute) => !SKIPPED.has(attribute.dataType.toUpperCase()))
    .map((attribute) => ({
      attribute,
      populated: input.records.flatMap((record) => {
        const raw = text(record.values[attribute.code]);
        return raw === null ? [] : [{ record, raw }];
      }),
    }))
    .filter((column) => column.populated.length > 0);
}

/** Numbers far outside the spread of the rest: beyond three interquartile ranges, on a log scale for amounts that span orders of magnitude. */
function outliers(domainCode: string, column: Column): Finding | null {
  const values = column.populated.flatMap(({ record, raw }) => {
    const value = numberOf(raw);
    return value === null ? [] : [{ record, value, raw }];
  });
  if (values.length < MIN_POPULATED) return null;
  const sorted = values.map((row) => row.value).sort((a, b) => a - b);
  const logScale = sorted[0] > 0 && sorted[sorted.length - 1] / sorted[0] > 1000;
  const scale = (value: number) => (logScale ? Math.log10(value) : value);
  const scaled = sorted.map(scale);
  const q1 = quantile(scaled, 0.25)!;
  const q3 = quantile(scaled, 0.75)!;
  const iqr = q3 - q1;
  if (!(iqr > 0)) return null;
  const lowScaled = q1 - 3 * iqr;
  const highScaled = q3 + 3 * iqr;
  const low = tidy(logScale ? 10 ** lowScaled : lowScaled);
  const high = tidy(logScale ? 10 ** highScaled : highScaled);
  const out = values.filter((row) => row.value < low || row.value > high);
  if (out.length === 0 || out.length > Math.max(3, Math.ceil(values.length * 0.05))) return null;
  const attribute = column.attribute;
  const median = quantile(sorted, 0.5)!;
  const expression = sorted[0] >= 0 && low <= 0 ? `${attribute.code} > ${high}` : `${attribute.code} < ${low} OR ${attribute.code} > ${high}`;
  return finding({
    key: `OUTLIER:${domainCode}:${attribute.code}`,
    kind: 'OUTLIER',
    domainCode,
    attributeCode: attribute.code,
    otherAttributeCode: null,
    label: `${attribute.name} far outside its usual range`,
    summary: `${plural(out.length, 'record')} of ${values.length.toLocaleString('en-US')} ${out.length === 1 ? 'has' : 'have'} ${attribute.name} ${sorted[0] >= 0 && low <= 0 ? `above ${high.toLocaleString('en-US')}` : `outside ${low.toLocaleString('en-US')} to ${high.toLocaleString('en-US')}`}, where the middle half of values sit between ${tidy(sorted[Math.floor(sorted.length / 4)]).toLocaleString('en-US')} and ${tidy(sorted[Math.floor((sorted.length * 3) / 4)]).toLocaleString('en-US')} (median ${tidy(median).toLocaleString('en-US')}).`,
    evidence: { populated: values.length, median: tidy(median), min: sorted[0], max: sorted[sorted.length - 1], fences: { low, high }, scale: logScale ? 'log' : 'linear', p1: quantile(sorted, 0.01), p99: quantile(sorted, 0.99) },
    expression,
    records: out.length,
    population: values.length,
    strength: 100 * 0.6 * usageWeight(attribute),
    members: out.sort((a, b) => Math.abs(scale(b.value) - scale(median)) - Math.abs(scale(a.value) - scale(median))).map((row) => member(row.record, row.raw)),
  });
}

/** A few negatives where nearly every value is zero or more. */
function negatives(domainCode: string, column: Column): Finding | null {
  const values = column.populated.flatMap(({ record, raw }) => {
    const value = numberOf(raw);
    return value === null ? [] : [{ record, value, raw }];
  });
  if (values.length < MIN_POPULATED) return null;
  const negative = values.filter((row) => row.value < 0);
  if (negative.length === 0 || negative.length > Math.max(1, Math.floor(values.length * 0.02))) return null;
  const attribute = column.attribute;
  return finding({
    key: `NEGATIVE:${domainCode}:${attribute.code}`,
    kind: 'NEGATIVE',
    domainCode,
    attributeCode: attribute.code,
    otherAttributeCode: null,
    label: `${attribute.name} negative on a few records`,
    summary: `${plural(negative.length, 'record')} of ${values.length.toLocaleString('en-US')} have a negative ${attribute.name}; every other value is zero or more.`,
    evidence: { populated: values.length, negative: negative.length },
    expression: `${attribute.code} < 0`,
    records: negative.length,
    population: values.length,
    strength: 100 * 0.7 * usageWeight(attribute),
    members: negative.map((row) => member(row.record, row.raw)),
  });
}

/** A value off the one shape nearly every other value has (an identifier, a code). */
function offShape(domainCode: string, column: Column): Finding | null {
  if (column.populated.length < MIN_POPULATED) return null;
  const shapes = new Map<string, number>();
  for (const { raw } of column.populated) shapes.set(shapeOf(raw), (shapes.get(shapeOf(raw)) || 0) + 1);
  if (shapes.size < 2) return null;
  const [dominant, count] = [...shapes.entries()].sort((a, b) => b[1] - a[1])[0];
  const share = count / column.populated.length;
  const distinct = new Set(column.populated.map(({ raw }) => raw)).size;
  // A free-text field has no main shape; a short list is a list, not a shape.
  if (share < 0.9 || distinct <= 8) return null;
  const off = column.populated.filter(({ raw }) => shapeOf(raw) !== dominant);
  const attribute = column.attribute;
  const expressible = dominant.length < 24;
  return finding({
    key: `OFF_SHAPE:${domainCode}:${attribute.code}`,
    kind: 'OFF_SHAPE',
    domainCode,
    attributeCode: attribute.code,
    otherAttributeCode: null,
    label: `${attribute.name} off its usual format`,
    summary: `${percent(share)} of ${attribute.name} values share one format (${dominant}: A is a letter, 9 a digit); ${plural(off.length, 'record')} do not.`,
    evidence: { populated: column.populated.length, shape: dominant, shapeShare: Math.round(share * 10000) / 10000, example: column.populated.find(({ raw }) => shapeOf(raw) === dominant)?.raw ?? null },
    expression: expressible ? `${attribute.code} !~ ${quote(shapePattern(dominant))}` : null,
    records: off.length,
    population: column.populated.length,
    strength: 100 * 0.7 * usageWeight(attribute),
    members: off.map(({ record, raw }) => member(record, raw)),
  });
}

/** A value outside the few an attribute ever takes: a typo, a different case, a code from another list. */
function rareValues(domainCode: string, column: Column): Finding | null {
  const type = column.attribute.dataType.toUpperCase();
  if (column.populated.length < 30 || NUMERIC.has(type) || DATES.has(type) || type === 'BOOLEAN') return null;
  const counts = new Map<string, number>();
  for (const { raw } of column.populated) counts.set(raw, (counts.get(raw) || 0) + 1);
  if (counts.size > 30 || counts.size < 2) return null;
  const common = [...counts.entries()].filter(([, count]) => count >= 3).map(([value]) => value);
  const looksLike = (value: string) => common.find((other) => other !== value && other.toLowerCase().replace(/[\s_-]+/g, '') === value.toLowerCase().replace(/[\s_-]+/g, '')) || null;
  // A rare value is suspect when it reads like a usual one written differently, or is written unlike every usual value
  // ("Senior Loan" among SENIOR_SECURED and SECOND_LIEN). A rare but well-formed value (a rating seen once) is not.
  const commonShapes = new Set(common.map((value) => shapeOf(value).replace(/A+/g, 'A').replace(/9+/g, '9')));
  const offForm = (value: string) => !commonShapes.has(shapeOf(value).replace(/A+/g, 'A').replace(/9+/g, '9'));
  const rare = [...counts.entries()]
    .filter(([value, count]) => count === 1 && count / column.populated.length < 0.02 && (looksLike(value) || offForm(value)))
    .map(([value]) => value);
  if (rare.length === 0 || rare.length > 3 || common.length === 0) return null;
  // A short list where every value is rare is not a list.
  if (common.reduce((sum, value) => sum + (counts.get(value) || 0), 0) / column.populated.length < 0.95) return null;
  const attribute = column.attribute;
  const members = column.populated.filter(({ raw }) => rare.includes(raw));
  const variants = rare.map((value) => ({ value, looksLike: looksLike(value) })).filter((row) => row.looksLike);
  return finding({
    key: `RARE_VALUE:${domainCode}:${attribute.code}`,
    kind: 'RARE_VALUE',
    domainCode,
    attributeCode: attribute.code,
    otherAttributeCode: null,
    label: `${attribute.name} has values seen only once`,
    summary: `${attribute.name} takes ${plural(common.length, 'usual value')} on ${percent(common.reduce((sum, value) => sum + (counts.get(value) || 0), 0) / column.populated.length)} of records; ${rare.map((value) => `"${value}"`).join(', ')} ${rare.length === 1 ? 'appears' : 'each appear'} once${variants.length ? `, and ${variants.map((row) => `"${row.value}" reads like "${row.looksLike}"`).join('; ')}` : ''}.`,
    evidence: { populated: column.populated.length, usual: common.slice(0, 30).map((value) => ({ value, count: counts.get(value) })), rare, variants },
    expression: `${attribute.code} NOT IN (${common.slice(0, 30).map(quote).join(', ')})`,
    records: members.length,
    population: column.populated.length,
    strength: 100 * (variants.length ? 0.8 : 0.55) * usageWeight(attribute),
    members: members.map(({ record, raw }) => member(record, raw, looksLike(raw))),
  });
}

/** Dates before 1900, or a few dates after the as-of date where nearly none are. */
function dateRange(domainCode: string, column: Column, asOf: string): Finding | null {
  if (!DATES.has(column.attribute.dataType.toUpperCase())) return null;
  const dates = column.populated.flatMap(({ record, raw }) => {
    const date = dateOf(raw);
    return date ? [{ record, date }] : [];
  });
  if (dates.length === 0) return null;
  const ancient = dates.filter((row) => row.date < '1900-01-01');
  const future = dates.filter((row) => row.date > asOf);
  const futureOdd = dates.length >= MIN_POPULATED && future.length > 0 && future.length <= Math.max(1, Math.floor(dates.length * 0.03));
  if (ancient.length === 0 && !futureOdd) return null;
  const attribute = column.attribute;
  const flagged = [...ancient, ...(futureOdd ? future : [])];
  const parts = [
    ancient.length ? `${plural(ancient.length, 'record')} before 1900` : '',
    futureOdd ? `${plural(future.length, 'record')} after ${asOf}, where ${percent(1 - future.length / dates.length)} are on or before it` : '',
  ].filter(Boolean);
  const clauses = [ancient.length ? `${attribute.code} < '1900-01-01'` : '', futureOdd ? `${attribute.code} > CURRENT_DATE` : ''].filter(Boolean);
  return finding({
    key: `DATE_RANGE:${domainCode}:${attribute.code}`,
    kind: 'DATE_RANGE',
    domainCode,
    attributeCode: attribute.code,
    otherAttributeCode: null,
    label: `${attribute.name} out of its usual dates`,
    summary: `${attribute.name}: ${parts.join('; ')}.`,
    evidence: { populated: dates.length, before1900: ancient.length, afterAsOf: future.length, asOf },
    expression: clauses.join(' OR '),
    records: flagged.length,
    population: dates.length,
    strength: 100 * (ancient.length ? 0.85 : 0.5) * usageWeight(attribute),
    members: flagged.map((row) => member(row.record, row.date)),
  });
}

/** Moves since the earlier date far larger than the attribute's other records made. */
function jumps(domainCode: string, column: Column, compareTo: string | null | undefined): Finding | null {
  const attribute = column.attribute;
  if (!compareTo || !attribute.timeVarying || !NUMERIC.has(attribute.dataType.toUpperCase())) return null;
  const moves = column.populated.flatMap(({ record, raw }) => {
    const now = numberOf(raw);
    const before = numberOf(record.previous?.[attribute.code]);
    if (now === null || before === null || before === 0) return [];
    return [{ record, raw, before, change: (now - before) / Math.abs(before) }];
  });
  if (moves.length < MIN_KIND) return null;
  const sizes = moves.map((move) => Math.abs(move.change)).sort((a, b) => a - b);
  const q1 = quantile(sizes, 0.25)!;
  const q3 = quantile(sizes, 0.75)!;
  const fence = Math.max(q3 + 3 * (q3 - q1), 0.5);
  const big = moves.filter((move) => Math.abs(move.change) > fence);
  if (big.length === 0 || big.length > Math.max(3, Math.ceil(moves.length * 0.1))) return null;
  return finding({
    key: `JUMP:${domainCode}:${attribute.code}`,
    kind: 'JUMP',
    domainCode,
    attributeCode: attribute.code,
    otherAttributeCode: null,
    label: `${attribute.name} moved far more than usual`,
    summary: `Since ${compareTo}, ${plural(big.length, 'record')} moved ${attribute.name} by more than ${percent(fence)}, while half of the ${moves.length.toLocaleString('en-US')} compared moved less than ${percent(quantile(sizes, 0.5)!)}.`,
    evidence: { compared: moves.length, compareTo, typicalMove: quantile(sizes, 0.5), p90Move: quantile(sizes, 0.9), fence: Math.round(fence * 10000) / 10000, note: 'Rules read one date, so a move between dates cannot be a rule yet.' },
    expression: null,
    records: big.length,
    population: moves.length,
    strength: 100 * 0.65 * usageWeight(attribute),
    members: big.sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).map((move) => member(move.record, move.raw, String(move.before))),
  });
}

/** The kinds a categorical attribute sorts records into, with the records of each. */
function kindsOf(column: Column): Map<string, ProfileRecord[]> | null {
  const type = column.attribute.dataType.toUpperCase();
  const kinds = new Map<string, ProfileRecord[]>();
  for (const { record, raw } of column.populated) kinds.set(raw, [...(kinds.get(raw) || []), record]);
  const categorical = CATEGORICAL.has(type) || (type === 'STRING' && kinds.size <= 8 && column.populated.length >= MIN_POPULATED);
  if (!categorical || kinds.size < 2 || kinds.size > 12) return null;
  const big = [...kinds.entries()].filter(([, records]) => records.length >= MIN_KIND);
  return big.length >= 2 ? new Map(big) : null;
}

function kindWords(column: Column, kind: string): string {
  const type = column.attribute.dataType.toUpperCase();
  if (type === 'BOOLEAN') return `${column.attribute.name} = ${kind === 'true' ? 'Yes' : 'No'}`;
  return `${column.attribute.name} = ${kind}`;
}

/**
 * Values that go together. For each attribute that sorts records into kinds
 * (rate type, lien, seniority, a yes/no flag), how often each other attribute
 * is filled for each kind. A kind that almost never has a value other kinds
 * nearly always have, holding it anyway, is a finding; so is a kind that nearly
 * always has a value, missing it, where other kinds often do not.
 */
function combinations(domainCode: string, columns: Column[], pairs: Set<string>): Finding[] {
  const out: Finding[] = [];
  for (const classifier of columns) {
    const kinds = kindsOf(classifier);
    if (!kinds) continue;
    for (const target of columns) {
      if (target === classifier || target.attribute.derived) continue;
      if (pairs.has(`${classifier.attribute.code}|${target.attribute.code}`)) continue;
      const filled = new Set(target.populated.map(({ record }) => record.id));
      const shares = [...kinds.entries()].map(([kind, records]) => ({ kind, records, with: records.filter((record) => filled.has(record.id)) }));
      for (const row of shares) {
        const share = row.with.length / row.records.length;
        const others = shares.filter((other) => other !== row);
        const otherShare = Math.max(...others.map((other) => other.with.length / other.records.length));
        const otherKind = others.find((other) => other.with.length / other.records.length === otherShare)!;
        // Present where this kind rarely has it and another kind nearly always does.
        if (row.with.length > 0 && share <= 0.35 && otherShare >= 0.9 && otherShare - share >= 0.6) {
          const words = kindWords(classifier, row.kind);
          out.push(finding({
            key: `GOES_WITH:${domainCode}:${target.attribute.code}:${classifier.attribute.code}:${row.kind}`,
            kind: 'GOES_WITH',
            domainCode,
            attributeCode: target.attribute.code,
            otherAttributeCode: classifier.attribute.code,
            label: `${target.attribute.name} on records with ${words}`,
            summary: `${percent(otherShare)} of records with ${kindWords(classifier, otherKind.kind)} have ${target.attribute.name}, against ${percent(share)} with ${words}. ${plural(row.with.length, 'record')} with ${words} ${row.with.length === 1 ? 'has' : 'have'} it: a value that usually belongs to the other kind.`,
            evidence: { kindAttribute: classifier.attribute.code, kind: row.kind, kindRecords: row.records.length, withValue: row.with.length, share: Math.round(share * 10000) / 10000, otherKind: otherKind.kind, otherShare: Math.round(otherShare * 10000) / 10000, byKind: shares.map((each) => ({ kind: each.kind, records: each.records.length, withValue: each.with.length })) },
            expression: `${classifier.attribute.code} IN (${quote(row.kind)}) AND ${target.attribute.code} IS NOT NULL`,
            records: row.with.length,
            population: row.records.length,
            strength: 100 * Math.min(1, (otherShare - share) * (row.records.length >= 20 ? 1 : 0.8)) * usageWeight(target.attribute) * 0.9,
            members: row.with.map((record) => member(record, text(record.values[target.attribute.code]) ?? null, row.kind)),
          }));
        }
        // Missing where this kind nearly always has it and another kind often does not (a plain required value is a missing-value group already).
        const lowest = Math.min(...others.map((other) => other.with.length / other.records.length));
        if (!target.attribute.required && row.records.length >= MIN_POPULATED && share >= 0.9 && share < 1 && lowest <= 0.5) {
          const missing = row.records.filter((record) => !filled.has(record.id));
          const words = kindWords(classifier, row.kind);
          out.push(finding({
            key: `MISSING_WITH:${domainCode}:${target.attribute.code}:${classifier.attribute.code}:${row.kind}`,
            kind: 'MISSING_WITH',
            domainCode,
            attributeCode: target.attribute.code,
            otherAttributeCode: classifier.attribute.code,
            label: `${target.attribute.name} missing on records with ${words}`,
            summary: `${percent(share)} of records with ${words} have ${target.attribute.name}, which records of other kinds often lack. ${plural(missing.length, 'record')} with ${words} ${missing.length === 1 ? 'does' : 'do'} not.`,
            evidence: { kindAttribute: classifier.attribute.code, kind: row.kind, kindRecords: row.records.length, withValue: row.with.length, share: Math.round(share * 10000) / 10000, lowestOtherShare: Math.round(lowest * 10000) / 10000, byKind: shares.map((each) => ({ kind: each.kind, records: each.records.length, withValue: each.with.length })) },
            expression: `${classifier.attribute.code} IN (${quote(row.kind)}) AND ${target.attribute.code} IS NULL`,
            records: missing.length,
            population: row.records.length,
            strength: 100 * share * 0.75 * usageWeight(target.attribute),
            members: missing.map((record) => member(record, null, row.kind)),
          }));
        }
      }
    }
  }
  return out;
}

/** Unmeasured attributes that something reads: no rule, not required, and a compliance test, calculation or report depends on them. */
function unmeasured(domainCode: string, column: Column, alreadyFound: boolean): Finding | null {
  const attribute = column.attribute;
  if (alreadyFound || attribute.usedBy <= 0) return null;
  return finding({
    key: `UNMEASURED:${domainCode}:${attribute.code}`,
    kind: 'UNMEASURED',
    domainCode,
    attributeCode: attribute.code,
    otherAttributeCode: null,
    label: `${attribute.name} has no rule and is read by ${plural(attribute.usedBy, 'rule or report', 'rules or reports')}`,
    summary: `No data quality rule checks ${attribute.name} and it is not required, yet ${attribute.readBy.slice(0, 2).join(' and ') || plural(attribute.usedBy, 'rule or report', 'rules or reports')} ${attribute.usedBy === 1 ? 'reads' : 'read'} it. ${plural(column.populated.length, 'record')} have a value.`,
    evidence: { populated: column.populated.length, usedBy: attribute.usedBy, readBy: attribute.readBy },
    expression: null,
    records: column.populated.length,
    population: column.populated.length,
    strength: 100 * (0.25 + 0.05 * Math.min(attribute.usedBy, 5)),
    members: [],
  });
}

/** Every finding for one record type, strongest first, with its coverage. */
export function profileType(input: ProfileTypeInput): { findings: Finding[]; coverage: TypeCoverage } {
  const domainCode = input.domainCode.toUpperCase();
  const columns = columnsOf(input);
  const { single, pairs } = ruledAttributes(input.rules, domainCode, input.attributes.map((attribute) => attribute.code));
  const found: Finding[] = [];
  const findingAttributes = new Set<string>();
  for (const column of columns) {
    const code = column.attribute.code.toUpperCase();
    const type = column.attribute.dataType.toUpperCase();
    // A rule already checks this attribute: its own failures are rule groups, so only what moves between dates is added.
    const ruled = single.has(code);
    const own: Array<Finding | null> = ruled
      ? [jumps(domainCode, column, input.compareTo)]
      : [
          NUMERIC.has(type) ? outliers(domainCode, column) : null,
          NUMERIC.has(type) ? negatives(domainCode, column) : null,
          !NUMERIC.has(type) && !DATES.has(type) && type !== 'BOOLEAN' ? offShape(domainCode, column) : null,
          rareValues(domainCode, column),
          dateRange(domainCode, column, input.asOf),
          jumps(domainCode, column, input.compareTo),
        ];
    for (const each of own) {
      if (!each) continue;
      found.push(each);
      findingAttributes.add(code);
    }
  }
  for (const each of combinations(domainCode, columns, pairs)) {
    found.push(each);
    findingAttributes.add(String(each.attributeCode).toUpperCase());
  }
  const unmeasuredColumns = columns.filter((column) => !single.has(column.attribute.code.toUpperCase()) && !column.attribute.required);
  for (const column of unmeasuredColumns) {
    const each = unmeasured(domainCode, column, findingAttributes.has(column.attribute.code.toUpperCase()));
    if (each) found.push(each);
  }
  const findings = found.sort((a, b) => b.strength - a.strength || b.records - a.records || a.key.localeCompare(b.key)).slice(0, FINDINGS_PER_TYPE);
  return {
    findings,
    coverage: {
      domainCode,
      records: input.records.length,
      attributes: columns.length,
      measured: columns.length - unmeasuredColumns.length,
      unmeasured: unmeasuredColumns.length,
      findings: findings.length,
      unmeasuredAttributes: unmeasuredColumns
        .map((column) => ({ code: column.attribute.code, name: column.attribute.name, populated: column.populated.length, usedBy: column.attribute.usedBy }))
        .sort((a, b) => b.usedBy - a.usedBy || b.populated - a.populated || a.name.localeCompare(b.name))
        .slice(0, 40),
    },
  };
}

export interface ProfileNorm {
  code: string;
  name: string;
  domainCode: string;
  appliesTo: string | null;
  expression: string;
  rationale: string;
  severity: string;
}

export interface NormPreview {
  /** Records the norm was tried on. */
  total: number;
  /** Records that break it. */
  failed: number;
  rows: Array<{ entityId?: string; entityCode?: string; entityName?: string; actualValue?: unknown }>;
}

const NORM_WEIGHT: Record<string, number> = { CRITICAL: 1, HIGH: 0.9, MEDIUM: 0.75, LOW: 0.6 };

/** What a norm found, read by the rule interpreter on every record of its type. Null when nothing breaks it, or a rule already checks the same thing. */
export function normFinding(norm: ProfileNorm, preview: NormPreview, rules: readonly ProfileRule[] = []): Finding | null {
  if (!(preview.failed > 0)) return null;
  const squash = (value: string) => value.replace(/\s+/g, ' ').trim().toUpperCase();
  if (rules.some((rule) => squash(rule.expression || '') === squash(norm.expression))) return null;
  const domainCode = norm.domainCode.toUpperCase();
  return finding({
    key: `NORM:${domainCode}:${norm.code}`,
    kind: 'NORM',
    domainCode,
    attributeCode: null,
    otherAttributeCode: null,
    label: norm.name,
    summary: `${plural(preview.failed, 'record')} of ${preview.total.toLocaleString('en-US')} break an industry norm: ${norm.name.charAt(0).toLowerCase()}${norm.name.slice(1)}. ${norm.rationale}`,
    evidence: { norm: norm.code, appliesTo: norm.appliesTo, rationale: norm.rationale, severity: norm.severity, tried: preview.total, broken: preview.failed },
    expression: norm.expression,
    records: preview.failed,
    population: preview.total,
    strength: 100 * (NORM_WEIGHT[String(norm.severity).toUpperCase()] ?? 0.75),
    members: preview.rows.map((row) => ({
      id: String(row.entityId || ''),
      code: String(row.entityCode || ''),
      name: String(row.entityName || ''),
      value: row.actualValue === null || row.actualValue === undefined ? null : String(row.actualValue),
    })).filter((row) => row.id),
  });
}

/** Coverage across record types, for the run and the Patterns tab. */
export function coverageTotals(coverage: readonly TypeCoverage[]) {
  return {
    recordTypes: coverage.length,
    attributes: coverage.reduce((sum, row) => sum + row.attributes, 0),
    measured: coverage.reduce((sum, row) => sum + row.measured, 0),
    unmeasured: coverage.reduce((sum, row) => sum + row.unmeasured, 0),
  };
}
