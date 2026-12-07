'use client';

import { domainLabel, targetKey, type ColumnAssignment, type MappingTarget } from '@/lib/feeds/suggest';

/**
 * The controls that place a column: the field it goes to and how it is cleaned
 * up. The load screen (LoadReview) and the Import maps page draw a column with
 * these, so a column is chosen the same way in both.
 */

export const TRANSFORM_CHIPS: Record<string, string> = {
  trim: 'Trims spaces',
  none: 'Keeps text',
  number: 'Removes commas',
  percent: 'Converts percents',
  date: 'Reads dates',
  uppercase: 'Uppercases',
  lowercase: 'Lowercases',
  list: 'Matches a list',
  replace: 'Replaces text',
};

/** Said after a field this client hides: the column still loads, but nobody will see the value on a record. */
export const HIDDEN_NOTE = ' (hidden for this client)';

/** Entity types whose code column is also their name, because the file has no separate name column. */
export function namesAsIdentity(assignments: ColumnAssignment[]): Set<string> {
  const domains = new Set<string>();
  for (const assignment of assignments) {
    if (assignment.role !== 'identity' || !assignment.domainCode) continue;
    const separateName = assignments.some((other) => other.role === 'name' && other.domainCode === assignment.domainCode && other.sourceColumn !== assignment.sourceColumn);
    if (!separateName) domains.add(assignment.domainCode);
  }
  return domains;
}

export function groupTargets(targets: MappingTarget[]): [string, MappingTarget[]][] {
  const groups = new Map<string, MappingTarget[]>();
  for (const target of targets) groups.set(target.group, [...(groups.get(target.group) || []), target]);
  return [...groups.entries()];
}

export function fieldLabel(assignment: ColumnAssignment, targets: MappingTarget[], nameAsIdentity?: Set<string>) {
  if (assignment.role === 'identity' && assignment.domainCode && nameAsIdentity?.has(assignment.domainCode)) {
    return `${domainLabel(assignment.domainCode)} · Name`;
  }
  const known = targets.find((target) => target.key === targetKey(assignment));
  if (known) return known.hiddenForClient ? `${known.label}${HIDDEN_NOTE}` : known.label;
  if (assignment.role === 'ignore') return 'Not loaded';
  if (assignment.role === 'as_of') return 'As-of date';
  if (assignment.role === 'source') return 'Source';
  if (assignment.role === 'filter') return 'Row filter';
  return `${domainLabel(assignment.domainCode)} · ${assignment.attributeCode || assignment.role}`;
}

function optionLabel(target: MappingTarget, nameAsIdentity?: Set<string>) {
  if (target.role === 'identity' && target.domainCode && nameAsIdentity?.has(target.domainCode)) {
    return `${domainLabel(target.domainCode)} · Name`;
  }
  return target.hiddenForClient ? `${target.label}${HIDDEN_NOTE}` : target.label;
}

export function TargetSelect({
  value,
  targets,
  targetsByGroup,
  nameAsIdentity,
  onChange,
  ariaLabel,
  disabled,
}: {
  value: string;
  targets: MappingTarget[];
  targetsByGroup: [string, MappingTarget[]][];
  nameAsIdentity?: Set<string>;
  onChange: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const known = targets.some((target) => target.key === value);
  return (
    <select aria-label={ariaLabel} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      {!known && <option value={value}>{value}</option>}
      {targetsByGroup.map(([group, groupTargets]) => (
        <optgroup key={group} label={group}>
          {groupTargets.filter((target) => !(target.role === 'name' && target.domainCode && nameAsIdentity?.has(target.domainCode))).map((target) => (
            <option key={target.key} value={target.key}>{optionLabel(target, nameAsIdentity)}</option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
