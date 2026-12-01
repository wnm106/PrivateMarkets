/**
 * Every figure a report draws is a binding. A value read from a record opens
 * its sources (the record, the attribute, the winning source and when it was
 * known); a figure worked out from others opens its formula and the bindings
 * it was worked out from. The preview's right-click reads these.
 */
import type { BoundSubject, Source } from './extract.ts';

export type Binding =
  | {
      kind: 'attr';
      label: string;
      entityId: string;
      entityName: string;
      domain: string;
      attribute: string;
      attributeName: string;
      value: unknown;
      display: string;
      source: Source | null;
    }
  | { kind: 'derived'; label: string; formula: string; inputs: string[]; value: unknown; display: string; rows?: number };

export class Binder {
  readonly all: Record<string, Binding> = {};
  private n = 0;
  private byAttr = new Map<string, string>();
  constructor(private readonly bound: BoundSubject) {}

  /** A value of a row returned by a query: `field` may be a lookup ("iss.SECTOR"). */
  attr(row: Record<string, any>, field: string, display: string, label?: string): string {
    const dot = field.indexOf('.');
    const alias = dot < 0 ? null : field.slice(0, dot);
    const attribute = dot < 0 ? field : field.slice(dot + 1);
    const entityId = alias ? row[`${alias}.entity_id`] : row.entity_id;
    const entityName = alias ? row[`${alias}.entity_name`] ?? alias : row.entity_name;
    const memo = `${entityId}|${attribute}|${display}`;
    const known = this.byAttr.get(memo);
    if (known) return known;
    const key = `b${this.n++}`;
    this.all[key] = {
      kind: 'attr',
      label: label ?? this.bound.attributeNames[attribute] ?? attribute,
      entityId,
      entityName: entityName ?? '',
      domain: alias ? alias.toUpperCase() : row.domain_code,
      attribute,
      attributeName: this.bound.attributeNames[attribute] ?? (attribute === 'entity_name' ? 'Name' : attribute),
      value: row[field] ?? null,
      display,
      source: this.bound.sources[`${entityId}|${attribute}`] ?? null,
    };
    this.byAttr.set(memo, key);
    return key;
  }

  derived(label: string, formula: string, inputs: string[], value: unknown, display: string, rows?: number): string {
    const key = `b${this.n++}`;
    this.all[key] = { kind: 'derived', label, formula, inputs: inputs.filter(Boolean), value, display, rows };
    return key;
  }
}

// ---------------------------------------------------------------------------
// Formatting: values are rounded only for display
// ---------------------------------------------------------------------------

export const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const grouped = (n: number, d: number) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
export const NA = 'n/a';

/** Money in millions: 12.3 (negative in parentheses). */
export const m = (v: unknown, d = 1) => {
  const n = num(v);
  if (n === null) return NA;
  const s = grouped(Math.abs(n) / 1e6, d);
  return n < 0 ? `(${s})` : s;
};
/** Money in millions with the sign and unit: $12.3M */
export const $m = (v: unknown, d = 1) => {
  const n = num(v);
  if (n === null) return NA;
  return n < 0 ? `($${grouped(-n / 1e6, d)}M)` : `$${grouped(n / 1e6, d)}M`;
};
/** Money in thousands: 4,175 */
export const k = (v: unknown) => {
  const n = num(v);
  if (n === null) return NA;
  const s = grouped(Math.abs(n) / 1e3, 0);
  return n < 0 ? `(${s})` : s;
};
export const pct = (v: unknown, d = 1) => {
  const n = num(v);
  return n === null ? NA : `${grouped(n, d)}%`;
};
export const x = (v: unknown, d = 2) => {
  const n = num(v);
  return n === null ? NA : `${grouped(n, d)}x`;
};
export const bps = (v: unknown) => {
  const n = num(v);
  return n === null ? NA : `+${grouped(n, 0)}`;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const date = (v: unknown) => {
  if (!v) return NA;
  const [y, mo, d] = String(v).slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[mo - 1]} ${y}`;
};
export const monthYear = (v: unknown) => {
  if (!v) return NA;
  const [y, mo] = String(v).slice(0, 10).split('-').map(Number);
  return `${MONTHS[mo - 1]} ${y}`;
};
export const quarter = (v: unknown) => {
  if (!v) return NA;
  const [y, mo] = String(v).slice(0, 10).split('-').map(Number);
  return `Q${Math.ceil(mo / 3)} ${y}`;
};

/** CODES_LIKE_THIS as words: "Services business". Codes the client uses stay codes elsewhere. */
export const words = (v: unknown) => {
  if (v === null || v === undefined || v === '') return NA;
  const s = String(v).replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export const sum = (rows: Array<Record<string, any>>, field: string) => rows.reduce((t, r) => t + (num(r[field]) ?? 0), 0);
export const wavg = (rows: Array<Record<string, any>>, field: string, weight: string) => {
  let w = 0;
  let t = 0;
  for (const r of rows) {
    const v = num(r[field]);
    const ww = num(r[weight]);
    if (v === null || ww === null) continue;
    w += ww;
    t += v * ww;
  }
  return w ? t / w : null;
};
