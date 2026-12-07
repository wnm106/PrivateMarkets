import type { ColumnAssignment } from './suggest';

/**
 * Comparing column choices: between two versions of a saved map, or between a
 * file's choices and its saved map. Pure, so the browser can use it too.
 */

/** What one column did in a version, for comparing versions. */
export interface ColumnState {
  key: string;
  transform: string;
  filterEquals: string | null;
  values: { from: string; to: string }[];
}

/** The key that says what a column does, for comparing versions. */
export function columnState(item: Pick<ColumnAssignment, 'role' | 'domainCode' | 'attributeCode' | 'parentDomainCode' | 'filterEquals' | 'transform'>): ColumnState {
  const key = item.role === 'ignore' || item.role === 'as_of' || item.role === 'source' || item.role === 'filter'
    ? item.role
    : item.role === 'identity' || item.role === 'name' ? `${item.role}:${item.domainCode}`
    : item.role === 'parent' ? `parent:${item.parentDomainCode}`
    : `${item.role}:${item.domainCode}:${item.attributeCode}`;
  return {
    key,
    transform: item.transform?.kind || 'none',
    filterEquals: item.filterEquals || null,
    values: [...(item.transform?.values || [])].sort((left, right) => left.from.localeCompare(right.from)),
  };
}

function sameState(left: ColumnState | null, right: ColumnState | null): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Columns whose choice differs between two versions of a map. */
export function compareColumns(before: ColumnAssignment[], after: ColumnAssignment[]): ColumnChange[] {
  const keyed = (items: ColumnAssignment[]) => new Map(items.map((item) => [item.sourceColumn.trim().toLowerCase(), item]));
  const was = keyed(before);
  const now = keyed(after);
  const names = new Map<string, string>();
  for (const item of [...before, ...after]) if (!names.has(item.sourceColumn.trim().toLowerCase())) names.set(item.sourceColumn.trim().toLowerCase(), item.sourceColumn);
  const changes: ColumnChange[] = [];
  for (const [key, column] of names) {
    const left = was.get(key) ? columnState(was.get(key)!) : null;
    const right = now.get(key) ? columnState(now.get(key)!) : null;
    if (!sameState(left, right)) changes.push({ column, before: left, after: right });
  }
  return changes;
}


export interface ColumnChange {
  column: string;
  before: ColumnState | null;
  after: ColumnState | null;
}

/** The file's columns that the saved map places, and places differently. A column the map has never seen is not a difference. */
export function differingColumns(file: ColumnAssignment[], saved: ColumnAssignment[]): ColumnChange[] {
  const known = new Set(saved.map((item) => item.sourceColumn.trim().toLowerCase()));
  return compareColumns(saved, file.filter((item) => known.has(item.sourceColumn.trim().toLowerCase())))
    .filter((change) => change.before && change.after);
}
