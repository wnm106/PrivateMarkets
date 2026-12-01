export interface AttributeDisplay {
  dataType?: string | null;
  displayFormat?: string | null;
  numericPrecision?: number | null;
  unitOfMeasure?: string | null;
  /** For REFERENCE attributes: the entity type the value points to. */
  referenceDomainCode?: string | null;
}

/** The entity type a field points to, when it is a reference to a record. */
export function referenceTarget(meta?: AttributeDisplay | null): string | null {
  const type = (meta?.dataType || '').trim().toUpperCase();
  return type === 'REFERENCE' && meta?.referenceDomainCode ? meta.referenceDomainCode : null;
}

export type DisplayKind = 'date' | 'currency' | 'percentage' | 'number' | 'integer' | 'boolean' | 'text';

const DATE_TYPES = new Set(['DATE', 'TIMESTAMP', 'DATETIME']);
const INTEGER_TYPES = new Set(['INTEGER']);
const NUMBER_TYPES = new Set(['NUMBER', 'DECIMAL', 'FLOAT', 'NUMERIC', 'INTEGER', 'CURRENCY', 'PERCENTAGE', 'PERCENT']);

/** Mask follows the attribute data type. A numeric display format only refines a numeric type. */
export function attributeDisplayKind(meta?: AttributeDisplay | null): DisplayKind {
  const type = (meta?.dataType || '').trim().toUpperCase();
  const format = (meta?.displayFormat || '').trim().toLowerCase();

  if (DATE_TYPES.has(type)) return 'date';
  if (type === 'BOOLEAN') return 'boolean';
  if (!NUMBER_TYPES.has(type)) return 'text';
  if (type === 'PERCENTAGE' || type === 'PERCENT' || format === 'percentage' || format === 'percent') return 'percentage';
  if (type === 'CURRENCY' || format === 'currency') return 'currency';
  if (INTEGER_TYPES.has(type)) return 'integer';
  return 'number';
}

export function formatAttributeDisplay(value: string | null | undefined, meta?: AttributeDisplay | null): string {
  if (value == null) return '';
  const raw = String(value).trim();
  if (!raw) return '';

  const kind = attributeDisplayKind(meta);
  if (kind === 'date') return formatDateValue(raw);
  if (kind === 'boolean') return formatBooleanValue(raw);
  if (kind === 'currency' || kind === 'percentage' || kind === 'number' || kind === 'integer') {
    return formatNumericValue(raw, kind, meta);
  }
  return raw;
}

/** A value as stored, with the attribute that says how to write it. */
export interface StoredValue {
  attributeCode: string;
  value: string | null;
}

/**
 * Orders two values of one column: numbers by amount, dates by day, anything else by
 * the words on screen, which a formatted number or date would sort wrongly.
 */
export function compareAttributeValues(
  left: { kind: DisplayKind; raw: string | null | undefined; text: string },
  right: { kind: DisplayKind; raw: string | null | undefined; text: string },
): number {
  if (left.kind === right.kind && left.kind === 'date') return String(left.raw ?? '').localeCompare(String(right.raw ?? ''));
  if (NUMERIC_KINDS.has(left.kind) && NUMERIC_KINDS.has(right.kind)) {
    const a = left.raw ? parseNumericToken(left.raw) : Number.NaN;
    const b = right.raw ? parseNumericToken(right.raw) : Number.NaN;
    if (Number.isFinite(a) && Number.isFinite(b)) return a - b;
  }
  return left.text.localeCompare(right.text, undefined, { numeric: true });
}

export type TableCellAlign = 'left' | 'right' | 'center';

/** Text stays left. Numbers and dates line up on the right. Yes/no values sit in the center. */
export function tableCellAlign(dataType?: string | null): TableCellAlign {
  const kind = attributeDisplayKind({ dataType });
  if (kind === 'boolean') return 'center';
  if (kind === 'date' || kind === 'currency' || kind === 'percentage' || kind === 'number' || kind === 'integer') return 'right';
  return 'left';
}

export function inputTypeFor(kind: DisplayKind): 'date' | 'number' | 'text' {
  if (kind === 'date') return 'date';
  if (kind === 'currency' || kind === 'percentage' || kind === 'number' || kind === 'integer') return 'number';
  return 'text';
}

const NUMERIC_KINDS = new Set<DisplayKind>(['currency', 'percentage', 'number', 'integer']);

/** Date uses a date control. A number stays a text field: a currency or percent mask is not a valid number, and switching the control to type=number clears it. */
export function editorInputType(kind: DisplayKind): 'date' | 'text' {
  return kind === 'date' ? 'date' : 'text';
}

export function editorInputMode(kind: DisplayKind): 'decimal' | 'numeric' | undefined {
  if (kind === 'integer') return 'numeric';
  if (NUMERIC_KINDS.has(kind)) return 'decimal';
  return undefined;
}

/** A focused number shows the stored digits. The mask is only for the resting field. */
export function editorFieldValue(value: string, meta: AttributeDisplay | null | undefined, focused: boolean): string {
  const kind = attributeDisplayKind(meta);
  const raw = inputValueFor(kind, value);
  if (!focused && NUMERIC_KINDS.has(kind)) return formatAttributeDisplay(raw, meta) || raw;
  return raw;
}

/** Whether a field takes only a number. */
export function isNumericKind(kind: DisplayKind): boolean {
  return NUMERIC_KINDS.has(kind);
}

/**
 * What a numeric control lets through. Digits, one decimal point and a leading minus only;
 * grouping commas, currency marks, units and letters belong to the display mask, never to the
 * value. A pasted "1,234.50" or "$1,234.50" arrives as 1234.50. Decimals stop at the
 * attribute's precision (currency defaults to 2, an integer takes none).
 */
export function sanitizeNumericInput(text: string, kind: DisplayKind, meta?: AttributeDisplay | null): string {
  if (!NUMERIC_KINDS.has(kind)) return text;
  const negative = /^\s*[-−(]/.test(text);
  let cleaned = text.replace(/[^0-9.]/g, '');
  if (kind === 'integer') cleaned = cleaned.replace(/\..*$/, '');
  const dot = cleaned.indexOf('.');
  if (dot >= 0) cleaned = cleaned.slice(0, dot + 1) + cleaned.slice(dot + 1).replace(/\./g, '');
  const precision = meta?.numericPrecision;
  const limit = kind === 'integer' ? 0 : precision != null && !Number.isNaN(precision) ? Math.max(0, precision) : kind === 'currency' ? 2 : null;
  if (limit !== null && dot >= 0) cleaned = cleaned.slice(0, dot + 1 + limit);
  return negative && cleaned !== '' ? `-${cleaned}` : cleaned;
}

/** A finished number: no dangling point or sign, no leading zeros beyond one. */
export function settleNumericInput(text: string): string {
  if (!/\d/.test(text)) return '';
  const negative = text.startsWith('-');
  let body = text.replace(/^-/, '').replace(/\.$/, '');
  body = body.replace(/^0+(?=\d)/, '');
  if (body.startsWith('.')) body = `0${body}`;
  return negative && Number(body) !== 0 ? `-${body}` : body;
}

export function inputStepFor(kind: DisplayKind): string | undefined {
  if (kind === 'integer') return '1';
  if (kind === 'currency' || kind === 'percentage' || kind === 'number') return 'any';
  return undefined;
}

/** Date controls require yyyy-mm-dd. Other controls keep the stored text. */
export function inputValueFor(kind: DisplayKind, value: string): string {
  if (kind !== 'date') return value;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : value;
}

function formatDateValue(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return value;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return value;
  const label = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const time = value.slice(10).match(/[T ](\d{2}:\d{2})/);
  return time && time[1] !== '00:00' ? `${label} ${time[1]}` : label;
}

function formatBooleanValue(value: string): string {
  const token = value.toLowerCase();
  if (token === 'true' || token === 'yes' || token === 'y' || token === '1') return 'Yes';
  if (token === 'false' || token === 'no' || token === 'n' || token === '0') return 'No';
  return value;
}

/** Unit written after a plain number. Percent and currency already carry their own mark. */
function measureSuffix(format?: string | null): string {
  const token = (format || '').trim().toLowerCase();
  if (token === 'bps' || token === 'basis_points' || token === 'basis-points') return ' bps';
  if (token === 'years' || token === 'year') return ' yrs';
  if (token === 'months' || token === 'month') return ' mo';
  if (token === 'multiple' || token === 'x') return 'x';
  return '';
}

function parseNumericToken(value: string): number {
  const cleaned = value
    .replace(/,/g, '')
    .replace(/\s*(%|bps|yrs|mo)$/i, '')
    .replace(/x$/i, '')
    .trim();
  return Number(cleaned);
}

function formatNumericValue(value: string, kind: DisplayKind, meta?: AttributeDisplay | null): string {
  const parsed = parseNumericToken(value);
  if (!Number.isFinite(parsed)) return value;
  const precision = meta?.numericPrecision;
  const digits = precision == null || Number.isNaN(precision) ? null : Math.max(0, precision);

  if (kind === 'currency') {
    const code = (meta?.unitOfMeasure || '').trim().toUpperCase();
    const currency = /^[A-Z]{3}$/.test(code) ? code : 'USD';
    const places = digits ?? 2;
    return parsed.toLocaleString('en-US', {
      style: 'currency',
      currency,
      useGrouping: true,
      minimumFractionDigits: places,
      maximumFractionDigits: places,
    });
  }

  if (kind === 'percentage') {
    const places = digits ?? 2;
    return `${parsed.toLocaleString('en-US', { useGrouping: true, minimumFractionDigits: 0, maximumFractionDigits: places })}%`;
  }

  if (kind === 'integer') {
    return parsed.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 0 });
  }

  const body = parsed.toLocaleString('en-US', {
    useGrouping: true,
    minimumFractionDigits: digits ?? 0,
    maximumFractionDigits: digits ?? 6,
  });
  return `${body}${measureSuffix(meta?.displayFormat)}`;
}
