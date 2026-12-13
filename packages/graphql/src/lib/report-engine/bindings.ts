/**
 * Every figure a report draws is a binding. A value read from a record opens its
 * sources (the record, the attribute, the winning source and when it was valid
 * and known); a figure worked out from others opens its formula and the bindings
 * it was worked out from. The preview's right-click reads these, and a run keeps
 * them as its figure ledger.
 */

export type DataRow = Record<string, any>;

export interface ValueSource {
  source: string;
  sourceCode?: string | null;
  precedence: number | null;
  validFrom: string | null;
  knownFrom: string | null;
  manual: boolean;
  competing: number;
}

/** What the bind step hands the interpreter. */
export interface BoundData {
  subject: { id: string; code: string; name: string; domain: string };
  dates: { asOfDate: string; knowledgeDate: string };
  params?: Record<string, unknown>;
  /** Rows of each top-level query. */
  results: Record<string, DataRow[]>;
  /** Rows of each `per` query, by the entity id of the row it ran for. */
  perRow?: Record<string, Record<string, DataRow[]>>;
  /** `${entityId}|${ATTRIBUTE}` -> the winning source of that value at the run's dates. */
  sources?: Record<string, ValueSource>;
  attributeNames?: Record<string, string>;
  /**
   * Values of the fields read that are on a reference list, code to the list's name
   * (HOTEL_GAMING_LEISURE -> "Hotel, Gaming, & Leisure"), and each name to itself.
   * The words format shows a value by this name.
   */
  listLabels?: Record<string, string>;
}

export type Binding =
  | {
      kind: 'attr';
      label: string;
      entityId: string | null;
      entityName: string;
      /** The record's code, when the query returned it. Codes are unique within a client; names need not be. */
      entityCode?: string | null;
      attribute: string;
      attributeName: string;
      value: unknown;
      display: string;
      source: ValueSource | null;
    }
  | { kind: 'derived'; label: string; formula: string; inputs: string[]; value: unknown; display: string; rows?: number };

export class Binder {
  readonly all: Record<string, Binding> = {};
  private n = 0;
  private readonly attrs = new Map<string, string>();

  constructor(private readonly data: BoundData) {}

  /** A field of a row a query returned; `field` may be a lookup ("iss.SECTOR"). */
  attr(row: DataRow, field: string, display: string): string {
    const dot = field.indexOf('.');
    const alias = dot < 0 ? null : field.slice(0, dot);
    const attribute = dot < 0 ? field : field.slice(dot + 1);
    const entityId: string | null = (alias ? row[`${alias}.entity_id`] : row.entity_id) ?? null;
    const memo = `${entityId}|${field}|${display}`;
    const known = this.attrs.get(memo);
    if (known) return known;
    const key = `b${this.n++}`;
    const names = this.data.attributeNames ?? {};
    const attributeName = attribute === 'entity_name' ? 'Name' : attribute === 'entity_code' ? 'Code' : names[attribute] ?? attribute;
    this.all[key] = {
      kind: 'attr',
      label: attributeName,
      entityId,
      entityName: String((alias ? row[`${alias}.entity_name`] : row.entity_name) ?? ''),
      entityCode: ((alias ? row[`${alias}.entity_code`] : row.entity_code) as string | undefined) || null,
      attribute,
      attributeName,
      value: row[field] ?? null,
      display,
      source: entityId ? this.data.sources?.[`${entityId}|${attribute}`] ?? null : null,
    };
    this.attrs.set(memo, key);
    return key;
  }

  derived(label: string, formula: string, inputs: Iterable<string>, value: unknown, display: string, rows?: number): string {
    const key = `b${this.n++}`;
    this.all[key] = { kind: 'derived', label, formula, inputs: [...new Set(inputs)].filter(Boolean), value, display, rows };
    return key;
  }
}
