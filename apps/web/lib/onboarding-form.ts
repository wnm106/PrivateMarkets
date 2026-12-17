/**
 * What the New records page holds while a flow is filled in, and the input it sends to Check and Create.
 * A related record is picked from those on file or set up new; the page keeps both so switching back
 * and forth loses nothing.
 */
import type { FlowNode } from '@tapestrai/graphql/src/lib/onboarding/flows';
import type { BookInput, OnboardingInput, RecordInput } from '@tapestrai/graphql/src/lib/onboarding/plan';

export interface FormRecord {
  key: string;
  /** PICK: one on file. NEW: set up here. A NEW-only node is always NEW. */
  mode: 'PICK' | 'NEW';
  existingId: string;
  /** Made by this onboarding earlier (a run reopened): on file, its fields filled in here. */
  id: string;
  name: string;
  code: string;
  template: string;
  attributes: Record<string, string>;
  /** Under it, by the child node's key. */
  children: Record<string, FormRecord[]>;
}

let seq = 0;
const nextKey = () => `r${(seq += 1)}`;

/** Fields a new row starts with: a tranche's rank follows its place. */
function startingValues(node: FlowNode, index: number): Record<string, string> {
  return node.essentials.includes('TRANCHE_RANK') ? { TRANCHE_RANK: String(index + 1) } : {};
}

/** A blank record for a node, with a blank one of each single record under it. Rows start with one row where the flow is about them. */
export function blankRecord(node: FlowNode, index = 0): FormRecord {
  const children: Record<string, FormRecord[]> = {};
  for (const child of node.children || []) children[child.key] = child.many ? [] : [blankRecord(child)];
  return {
    key: nextKey(),
    mode: node.mode === 'PICK_OR_NEW' ? 'PICK' : 'NEW',
    existingId: '', id: '', name: '', code: '', template: '', attributes: startingValues(node, index), children,
  };
}

/** A new flow: the root, and one row of the rows the flow is about (a deal's tranche, an investor's commitment). */
export function blankFlow(root: FlowNode): FormRecord {
  const record = blankRecord(root);
  for (const child of root.children || []) {
    if (child.many && (child.children || []).length) record.children[child.key] = [blankRecord(child, 0)];
  }
  return record;
}

/** What the page sends: a picked record as its id, a new one with what was typed (blanks left out). */
export function toInput(record: FormRecord): RecordInput {
  const attributes = Object.fromEntries(Object.entries(record.attributes).filter(([, value]) => value.trim() !== ''));
  const children = Object.fromEntries(Object.entries(record.children).map(([key, rows]) => [key, rows.map(toInput)]));
  // Made earlier: its fields and what is under it; its name and code are on file.
  if (record.id) return { id: record.id, attributes, children };
  if (record.mode === 'PICK') return record.existingId ? { existingId: record.existingId } : {};
  return {
    name: record.name.trim() || null,
    code: record.code.trim() || null,
    template: record.template || null,
    attributes,
    children,
  };
}

export interface BookRow extends BookInput { key: string }

export const blankBook = (startsOn: string): BookRow => ({ key: nextKey(), basis: 'GAAP', mode: 'SHADOW', startsOn });

/** Replace one record anywhere in the tree, by key. */
export function replaceRecord(record: FormRecord, key: string, next: FormRecord): FormRecord {
  if (record.key === key) return next;
  let changed = false;
  const children: Record<string, FormRecord[]> = {};
  for (const [childKey, rows] of Object.entries(record.children)) {
    children[childKey] = rows.map((row) => {
      const updated = replaceRecord(row, key, next);
      if (updated !== row) changed = true;
      return updated;
    });
  }
  return changed ? { ...record, children } : record;
}

const text = (value: unknown) => (value == null ? '' : String(value));

/**
 * The form for an input kept on a run (a draft, or one reopened on the records it made). A record picked
 * on file comes back On file, one made earlier comes back with its id, and every node of the flow has its
 * blank single records, as a new form does.
 */
export function fromInput(node: FlowNode, input: RecordInput | null | undefined, index = 0): FormRecord {
  const record = blankRecord(node, index);
  if (!input) return record;
  if (input.existingId) return { ...record, mode: 'PICK', existingId: text(input.existingId) };
  const children: Record<string, FormRecord[]> = {};
  for (const child of node.children || []) {
    const rows = input.children?.[child.key] || [];
    children[child.key] = child.many ? rows.map((row, rowIndex) => fromInput(child, row, rowIndex)) : [rows[0] ? fromInput(child, rows[0]) : blankRecord(child)];
  }
  return {
    ...record,
    mode: 'NEW',
    id: text(input.id),
    name: text(input.name),
    code: text(input.code),
    template: text(input.template),
    attributes: Object.fromEntries(Object.entries(input.attributes || {}).map(([code, value]) => [code, text(value)])),
    children,
  };
}

/** The books kept on a run, as rows. */
export const booksFromInput = (input: OnboardingInput | null | undefined): BookRow[] => (input?.books || []).map((row) => ({ ...row, key: nextKey() }));

/** Whether anything at all is filled in: a draft of nothing is not worth keeping. */
export function hasAnything(record: FormRecord): boolean {
  if (record.id || record.existingId || record.name.trim() || record.code.trim()) return true;
  if (Object.values(record.attributes).some((value) => value.trim())) return true;
  return Object.values(record.children).some((rows) => rows.some(hasAnything));
}
