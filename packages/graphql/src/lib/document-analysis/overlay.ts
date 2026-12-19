/**
 * A document family: the credit agreement with its amendments, side letters,
 * fee letters and intercreditor, and the drafts and term sheet before it.
 *
 * The agreement's terms on a date are the last full text in force (the original,
 * or an amendment and restatement) with every later amendment laid over it in
 * order, each changing only the fields it addresses. Two timelines apply:
 *   - effective date: when a member took effect (the As Of date picks the state);
 *   - knowledge: which reading of each member was on file (the Known date picks
 *     the extraction and each field's version, in the database read).
 * Drafts and term sheets are not in force; they are versions to compare.
 */
import type { EffectiveField, ExtractedField } from './types';

export type MemberRole =
  | 'ORIGINAL'
  | 'AMENDED_AND_RESTATED'
  | 'AMENDMENT'
  | 'SIDE_LETTER'
  | 'FEE_LETTER'
  | 'COMMITMENT_LETTER'
  | 'INTERCREDITOR'
  | 'TERM_SHEET'
  | 'DRAFT'
  | 'OTHER';

export const MEMBER_ROLES: Array<{ code: MemberRole; label: string; effect: 'FULL' | 'OVERLAY' | 'VERSION' }> = [
  { code: 'ORIGINAL', label: 'Original agreement', effect: 'FULL' },
  { code: 'AMENDED_AND_RESTATED', label: 'Amended and restated', effect: 'FULL' },
  { code: 'AMENDMENT', label: 'Amendment', effect: 'OVERLAY' },
  { code: 'SIDE_LETTER', label: 'Side letter', effect: 'OVERLAY' },
  { code: 'FEE_LETTER', label: 'Fee letter', effect: 'OVERLAY' },
  { code: 'COMMITMENT_LETTER', label: 'Commitment letter', effect: 'VERSION' },
  { code: 'INTERCREDITOR', label: 'Intercreditor agreement', effect: 'OVERLAY' },
  { code: 'TERM_SHEET', label: 'Term sheet', effect: 'VERSION' },
  { code: 'DRAFT', label: 'Draft', effect: 'VERSION' },
  { code: 'OTHER', label: 'Other', effect: 'OVERLAY' },
];

export function roleEffect(role: string | null | undefined): 'FULL' | 'OVERLAY' | 'VERSION' {
  return MEMBER_ROLES.find((item) => item.code === role)?.effect ?? 'VERSION';
}

export function roleLabel(role: string | null | undefined): string {
  return MEMBER_ROLES.find((item) => item.code === role)?.label ?? (role || 'Not in a family');
}

export interface FamilyMember {
  documentId: string;
  title: string;
  role: MemberRole | string;
  label: string | null;
  seq: number;
  /** The member's effective date, else the date on the document. */
  effectiveDate: string | null;
  /** The fields of the member's reading on file at the Known date. Null when it has not been read. */
  fields: ExtractedField[] | null;
}

/** Members in the order they took effect: by date, then by their place in the chain. Undated ones come after the dated, by place. */
export function chronological<T extends Pick<FamilyMember, 'effectiveDate' | 'seq'>>(members: readonly T[]): T[] {
  return [...members].sort((a, b) => {
    const left = a.effectiveDate ?? '9999-12-31';
    const right = b.effectiveDate ?? '9999-12-31';
    return left === right ? a.seq - b.seq : left < right ? -1 : 1;
  });
}

export interface EffectiveState {
  asOfDate: string | null;
  /** The full text the state starts from. */
  base: FamilyMember | null;
  /** The members laid over it, in order. */
  applied: FamilyMember[];
  /** In force members that take effect after the As Of date. */
  pending: FamilyMember[];
  /** Members in force whose reading is not on file, so the state may be missing their changes. */
  unread: FamilyMember[];
  fields: Record<string, EffectiveField>;
}

function asEffective(field: ExtractedField, member: FamilyMember): EffectiveField {
  return { ...field, documentId: member.documentId, documentTitle: member.title, memberRole: member.role, effectiveDate: member.effectiveDate };
}

/** The agreement's terms in force at the As Of date. Null As Of is every member in force. */
export function effectiveState(members: readonly FamilyMember[], asOfDate: string | null): EffectiveState {
  const executed = chronological(members.filter((member) => roleEffect(member.role) !== 'VERSION'));
  const inForce = executed.filter((member) => !asOfDate || !member.effectiveDate || member.effectiveDate <= asOfDate);
  const pending = executed.filter((member) => !inForce.includes(member));
  let baseIndex = -1;
  inForce.forEach((member, index) => {
    if (roleEffect(member.role) === 'FULL') baseIndex = index;
  });
  const base = baseIndex >= 0 ? inForce[baseIndex] : null;
  const applied = inForce.slice(baseIndex + 1);
  const fields: Record<string, EffectiveField> = {};
  const unread: FamilyMember[] = [];
  if (base) {
    if (!base.fields) unread.push(base);
    for (const field of base.fields ?? []) fields[field.fieldCode] = asEffective(field, base);
  }
  for (const member of applied) {
    if (!member.fields) {
      unread.push(member);
      continue;
    }
    for (const field of member.fields) {
      // An amendment changes only what it addresses.
      if (field.status === 'FOUND' || field.status === 'ABSENT') fields[field.fieldCode] = asEffective(field, member);
    }
  }
  return { asOfDate, base, applied, pending, unread, fields };
}

export interface FamilyStep {
  member: FamilyMember;
  /** STATE: the agreement in force once this member took effect. VERSION: a draft or term sheet read on its own. */
  kind: 'STATE' | 'VERSION';
  fields: Record<string, EffectiveField>;
  /** For a state, the members it is built from. */
  builtFrom: FamilyMember[];
}

/** Each member in order, with the fields to score it on: the state it brought into force, or the version itself. */
export function familySteps(members: readonly FamilyMember[]): FamilyStep[] {
  const ordered = chronological(members);
  const steps: FamilyStep[] = [];
  for (const member of ordered) {
    if (roleEffect(member.role) === 'VERSION') {
      const fields: Record<string, EffectiveField> = {};
      for (const field of member.fields ?? []) fields[field.fieldCode] = asEffective(field, member);
      steps.push({ member, kind: 'VERSION', fields, builtFrom: [member] });
      continue;
    }
    // The state once this member took effect: every executed member up to and including it.
    const upTo = ordered.slice(0, ordered.indexOf(member) + 1).filter((other) => roleEffect(other.role) !== 'VERSION');
    const state = effectiveState(upTo, null);
    steps.push({ member, kind: 'STATE', fields: state.fields, builtFrom: [...(state.base ? [state.base] : []), ...state.applied] });
  }
  return steps;
}
