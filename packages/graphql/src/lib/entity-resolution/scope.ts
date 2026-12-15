/**
 * Which name matches can be the same record, given where each record sits.
 *
 * Many record types are children of another (a deal's open item, a position's cash
 * flow, a capital structure's tranche). Their names repeat on every parent:
 * "Closing conditions satisfied" is an open item on every deal. Two such records under
 * different parents are different records however alike their names, so they are
 * never offered as duplicates. Where records share a parent, the type's identifier
 * (a due date, a security and trade date) tells them apart: two records whose
 * identifier fields both hold different values are not the same record either.
 *
 * Parents and identifiers come from `workOutContexts` (record-context.ts), the same
 * reader Data quality uses to show a record's chain, so no type is named here.
 */

import type { KeyPart, RecordContext } from '../record-context';

export type ApartReason =
  | { kind: 'parent'; left: string; right: string }
  | { kind: 'key'; attributeName: string; left: string; right: string };

/** The record directly above this one, or null for a top-level record or one with no parent linked. */
export function directParent(context: RecordContext | undefined): { id: string; name: string } | null {
  const step = context?.path[context.path.length - 1];
  return step ? { id: step.id, name: step.entityName } : null;
}

function keyValue(parts: readonly KeyPart[], code: string): string | null {
  const found = parts.find((part) => part.attributeCode.toUpperCase() === code);
  const text = found ? String(found.value).trim() : '';
  return text || null;
}

/** The first identifier field both records fill with different values. */
export function keyConflict(left: readonly KeyPart[], right: readonly KeyPart[]): { attributeName: string; left: string; right: string } | null {
  for (const part of left) {
    const code = part.attributeCode.toUpperCase();
    const mine = keyValue(left, code);
    const theirs = keyValue(right, code);
    if (mine && theirs && mine.toLowerCase() !== theirs.toLowerCase()) {
      return { attributeName: part.attributeName || code, left: mine, right: theirs };
    }
  }
  return null;
}

/**
 * Why two records of the same type cannot be the same record, or null when they can.
 * A record with no parent linked is still compared, so a stray copy is found.
 */
export function apart(left: RecordContext | undefined, right: RecordContext | undefined): ApartReason | null {
  const leftParent = directParent(left);
  const rightParent = directParent(right);
  if (leftParent && rightParent && leftParent.id !== rightParent.id) {
    return { kind: 'parent', left: leftParent.name, right: rightParent.name };
  }
  const conflict = keyConflict(left?.key ?? [], right?.key ?? []);
  if (conflict) return { kind: 'key', ...conflict };
  return null;
}

/** The reason in words, for a merge that is refused. */
export function apartMessage(reason: ApartReason): string {
  return reason.kind === 'parent'
    ? `These are different records: one belongs to ${reason.left} and the other to ${reason.right}.`
    : `These are different records: ${reason.attributeName} is ${reason.left} on one and ${reason.right} on the other.`;
}
