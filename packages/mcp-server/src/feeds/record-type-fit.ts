import { suggestTransform, type ColumnAssignment } from './suggest';
import type { SchemaColumnPlan } from './specialist';
import { numberText, parseUsDate } from './values';

/**
 * Whether a file fits the record types it was mapped to, and what to add when it does not.
 *
 * The mapping is made one column at a time, so two columns of a card statement can land
 * on a record type the rest of the file has nothing to do with. This looks at the file as
 * a whole: how many of its columns found a home. When few did, it lays out a record type
 * made from the file's own columns, for a person to accept, change or turn down.
 *
 * Nothing here reads or writes. It works from the column mapping alone, so a screen can
 * run it again as the person changes the mapping.
 */

/** A file with less than this share of its columns placed fits poorly. Set IMPORT_POOR_FIT_SHARE to change it. */
export const DEFAULT_POOR_FIT_SHARE = 0.5;
/** Fewer unplaced columns than this is a few fields to add, not a new kind of record. */
const MIN_UNPLACED = 3;
/** A column identifies a record when at least this share of the rows hold different values. */
const UNIQUE_SHARE = 0.98;

export const FIELD_TYPES = ['STRING', 'NUMBER', 'CURRENCY', 'PERCENTAGE', 'DATE', 'BOOLEAN'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FileFit {
  /** Columns of the file that hold values. */
  columns: number;
  /** Of those, the columns the mapping found somewhere to put. */
  placed: number;
  /** placed / columns, from 0 to 1. 1 when the file has no columns with values. */
  share: number;
  /** The columns with values that have nowhere to go. */
  unplaced: string[];
  /** The record types the mapping uses, the one with the most columns first. */
  recordTypes: { domainCode: string; columns: number; identified: boolean }[];
  /** The share under which the fit counts as poor. */
  poorShare: number;
  poor: boolean;
}

export type ProposedRole = 'identity' | 'name' | 'attribute' | 'skip';

export interface ProposedColumn {
  column: string;
  role: ProposedRole;
  /** The name the field would have. Not used for the identity and name columns. */
  fieldName: string;
  dataType: FieldType;
  samples: string[];
  /** How many different values the column holds. */
  distinctCount: number;
}

export interface RecordTypeProposal {
  name: string;
  columns: ProposedColumn[];
  rowCount: number;
}

/** The share to use, from the environment where it is set to a number between 0 and 1. */
export function poorFitShare(raw: string | undefined = typeof process !== 'undefined' ? process.env?.IMPORT_POOR_FIT_SHARE : undefined): number {
  const value = Number(raw);
  return raw && Number.isFinite(value) && value > 0 && value <= 1 ? value : DEFAULT_POOR_FIT_SHARE;
}

function hasValues(assignment: ColumnAssignment): boolean {
  return assignment.samples.length > 0 || (assignment.distinctCount ?? 0) > 0;
}

function words(value: string): string[] {
  return value.toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim().split(/\s+/).filter(Boolean);
}

/** A column a person chose to leave out is decided. It is not looking for a home. */
function leftOut(assignment: ColumnAssignment): boolean {
  return assignment.role === 'ignore' && assignment.suggestion.method === 'manual';
}

/** How well the file as a whole fits what it was mapped to. */
export function fileFit(assignments: ColumnAssignment[], options: { poorShare?: number } = {}): FileFit {
  const poorShare = options.poorShare ?? DEFAULT_POOR_FIT_SHARE;
  const filled = assignments.filter((assignment) => hasValues(assignment) && !leftOut(assignment));
  const unplaced = filled.filter((assignment) => assignment.role === 'ignore').map((assignment) => assignment.sourceColumn);
  const placed = filled.length - unplaced.length;
  const byType = new Map<string, { domainCode: string; columns: number; identified: boolean }>();
  for (const assignment of filled) {
    if (assignment.role === 'ignore' || !assignment.domainCode) continue;
    const entry = byType.get(assignment.domainCode) || { domainCode: assignment.domainCode, columns: 0, identified: false };
    entry.columns += 1;
    if (assignment.role === 'identity') entry.identified = true;
    byType.set(assignment.domainCode, entry);
  }
  const share = filled.length === 0 ? 1 : placed / filled.length;
  return {
    columns: filled.length,
    placed,
    share,
    unplaced,
    recordTypes: [...byType.values()].sort((a, b) => b.columns - a.columns || a.domainCode.localeCompare(b.domainCode)),
    poorShare,
    poor: share < poorShare && unplaced.length >= MIN_UNPLACED,
  };
}

/** The fit in words, for the person deciding. `labelOf` gives a record type the name the client calls it. */
export function describeFit(fit: FileFit, labelOf: (domainCode: string) => string = (code) => code): string {
  const parts = [
    fit.placed === 0
      ? `None of the ${fit.columns} columns in this file match anything that is tracked, so none would load.`
      : `${fit.placed} of the ${fit.columns} columns in this file have somewhere to go. The other ${fit.unplaced.length} match nothing that is tracked and would be left out.`,
  ];
  const adrift = fit.recordTypes.filter((type) => !type.identified).map((type) => labelOf(type.domainCode));
  if (adrift.length > 0) {
    parts.push(`Nothing in the file identifies ${adrift.join(' or ')} records, so the columns matched there would not load either.`);
  }
  return parts.join(' ');
}

function valuesOf(assignment: ColumnAssignment): string[] {
  const seen = new Set<string>();
  for (const value of [...(assignment.distinctValues || []).map((item) => item.value), ...assignment.samples]) {
    const text = String(value ?? '').trim();
    if (text) seen.add(text);
  }
  return [...seen];
}

const CODE_WORDS = new Set(['id', 'code', 'number', 'no', '#', 'ref', 'reference', 'key', 'account', 'zip', 'postal', 'phone', 'identifier']);
const IDENTITY_WORDS = new Set(['id', 'code', 'ref', 'reference', 'key', 'identifier', 'number', 'no', '#']);
const NAME_WORDS = new Set(['name', 'description', 'title']);

/** The data type a column's values call for. A code made of digits stays text, so a leading zero is kept. */
export function fieldTypeFor(column: string, values: string[]): FieldType {
  if (values.length === 0) return 'STRING';
  const share = (test: (value: string) => boolean) => values.filter(test).length / values.length;
  if (share((value) => parseUsDate(value) !== null) >= 0.9) return 'DATE';
  if (share((value) => /^(true|false|yes|no|y|n)$/i.test(value)) >= 0.9) return 'BOOLEAN';
  if (words(column).some((word) => CODE_WORDS.has(word))) return 'STRING';
  if (values.some((value) => /^0\d/.test(value))) return 'STRING';
  if (share((value) => value.endsWith('%') && numberText(value.slice(0, -1)) !== null) >= 0.9) return 'PERCENTAGE';
  if (share((value) => numberText(value) !== null) >= 0.9) return values.some((value) => /[$€£]/.test(value)) ? 'CURRENCY' : 'NUMBER';
  return 'STRING';
}

function titleFrom(text: string): string {
  const cleaned = text
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/\(\d+\)/g, ' ')
    .replace(/[_\-.]+/g, ' ')
    .replace(/\b\d{4,}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  // A record type is named for one record: a sheet called "Transaction Details" holds transaction details, one a row.
  const one = cleaned.replace(/([a-z])ies$/i, '$1y').replace(/([^su])s$/i, '$1');
  return one.charAt(0).toUpperCase() + one.slice(1).toLowerCase();
}

/**
 * A record type made from the file's own columns. It takes the columns with nowhere to go
 * and the ones on a record type the file does not identify, since those would not load
 * either. Columns on a record type the file does identify stay where they are.
 */
export function proposeRecordType(
  assignments: ColumnAssignment[],
  context: { fileName: string; tableName?: string | null; rowCount: number },
): RecordTypeProposal | null {
  const identified = new Set(assignments.filter((assignment) => assignment.role === 'identity' && assignment.domainCode).map((assignment) => assignment.domainCode as string));
  const free = assignments.filter((assignment) => {
    if (!hasValues(assignment) || leftOut(assignment)) return false;
    if (assignment.role === 'ignore') return true;
    return Boolean(assignment.domainCode) && !identified.has(assignment.domainCode as string);
  });
  if (free.length === 0) return null;

  const rowCount = Math.max(context.rowCount, 1);
  const columns: ProposedColumn[] = free.map((assignment) => ({
    column: assignment.sourceColumn,
    role: 'attribute',
    fieldName: assignment.sourceColumn.replace(/\s+/g, ' ').trim(),
    dataType: fieldTypeFor(assignment.sourceColumn, valuesOf(assignment)),
    samples: assignment.samples.slice(0, 3),
    distinctCount: assignment.distinctCount ?? valuesOf(assignment).length,
  }));

  // The column that tells one record from another: nearly every row different, and not a date or an amount.
  // A header that says it is a reference or a code wins over one that only happens to be unique.
  const unique = columns
    .filter((item) => item.distinctCount / rowCount >= UNIQUE_SHARE && item.dataType === 'STRING')
    .map((item) => ({ item, named: words(item.column).some((word) => IDENTITY_WORDS.has(word)) }))
    .sort((a, b) => Number(b.named) - Number(a.named) || b.item.distinctCount - a.item.distinctCount);
  const identity = unique[0]?.item;
  if (identity) identity.role = 'identity';

  const name = columns.find((item) => item !== identity && item.dataType === 'STRING' && words(item.column).some((word) => NAME_WORDS.has(word)));
  if (name) name.role = 'name';

  return {
    name: titleFrom(context.tableName || '') || titleFrom(context.fileName) || 'New record type',
    columns,
    rowCount: context.rowCount,
  };
}

export function recordTypeCode(name: string): string {
  return name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50);
}

export interface RecordTypeChoice {
  name: string;
  columns: { column: string; role: ProposedRole; fieldName?: string; dataType?: string }[];
}

export interface RecordTypePlan {
  domainCode: string;
  domainName: string;
  columns: SchemaColumnPlan[];
}

/**
 * Check what a person chose and turn it into the record type to create. Field codes carry
 * the record type's code in front, so a field called Amount here is not another type's Amount.
 */
export function planRecordType(choice: RecordTypeChoice, knownColumns: string[]): RecordTypePlan {
  const domainName = choice.name.replace(/\s+/g, ' ').trim();
  const domainCode = recordTypeCode(domainName);
  if (!domainCode) throw new Error('Name the record type first.');
  const known = new Set(knownColumns);
  const chosen = choice.columns.filter((item) => item.role !== 'skip');
  for (const item of chosen) {
    if (!known.has(item.column)) throw new Error(`"${item.column}" is not a column of this file.`);
  }
  const identities = chosen.filter((item) => item.role === 'identity');
  if (identities.length !== 1) throw new Error('Choose one column that tells one record from another.');
  if (chosen.filter((item) => item.role === 'name').length > 1) throw new Error('Only one column can be the name of the record.');

  const codes = new Set<string>();
  const columns: SchemaColumnPlan[] = chosen.map((item) => {
    if (item.role !== 'attribute') return { column: item.column, role: item.role as 'identity' | 'name' };
    const attributeName = (item.fieldName || item.column).replace(/\s+/g, ' ').trim();
    const slug = recordTypeCode(attributeName);
    if (!slug) throw new Error(`Name the field for "${item.column}".`);
    const attributeCode = `${domainCode}_${slug}`.slice(0, 100);
    if (codes.has(attributeCode)) throw new Error(`Two fields are called "${attributeName}". Give them different names.`);
    codes.add(attributeCode);
    const dataType = (FIELD_TYPES as readonly string[]).includes(String(item.dataType)) ? String(item.dataType) : 'STRING';
    return { column: item.column, role: 'attribute', attributeCode, attributeName, dataType };
  });
  return { domainCode, domainName, columns };
}

/** The mapping after the record type is added: its columns point at it, the skipped ones are left out, the rest stay. */
export function applyRecordTypePlan(assignments: ColumnAssignment[], plan: RecordTypePlan, skipped: string[] = []): ColumnAssignment[] {
  const byColumn = new Map(plan.columns.map((item) => [item.column, item]));
  const left = new Set(skipped);
  const label = plan.domainName.toLowerCase();
  return assignments.map((assignment) => {
    const item = byColumn.get(assignment.sourceColumn);
    if (!item) {
      if (!left.has(assignment.sourceColumn)) return assignment;
      return {
        ...assignment,
        role: 'ignore' as const,
        domainCode: null,
        attributeCode: null,
        parentDomainCode: null,
        suggestion: { method: 'manual' as const, confidence: 1, reason: 'You left this column out.' },
      };
    }
    const reason = item.role === 'identity'
      ? `Tells one ${label} from another. Chosen when the record type was added.`
      : item.role === 'name'
        ? `The name of each ${label}. Chosen when the record type was added.`
        : `${item.attributeName} was added with the record type.`;
    return {
      ...assignment,
      role: item.role,
      domainCode: plan.domainCode,
      attributeCode: item.role === 'attribute' ? item.attributeCode || null : null,
      parentDomainCode: null,
      filterEquals: null,
      transform: item.role === 'attribute' ? suggestTransform(assignment.samples, item.dataType || null, null) : { kind: 'trim' as const },
      suggestion: { method: 'manual' as const, confidence: 1, reason },
    };
  });
}
