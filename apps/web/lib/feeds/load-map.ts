/**
 * The load map: a file's columns arranged by the record type each one fills.
 *
 * Step 1 of a load ("Map the file to records") draws this, and its tabs publish the
 * same story to the assistant. No React here, so the screen and what it tells the
 * assistant are built from one function.
 */
import { dependencyLoadWaves } from './load-order';
import { previewTransform, domainLabel, feedMapFromAssignments, targetKey, type ColumnAssignment, type MappingTarget } from './suggest';

export type LoadMapSection = 'identity' | 'link' | 'field' | 'file' | 'skip';

export interface LoadMapColumn {
  /** Where the column sits in the file's assignments, so a change goes back to the right one. */
  index: number;
  assignment: ColumnAssignment;
  section: LoadMapSection;
  /** The match is unsure, so the person decides where it goes. */
  pending: boolean;
  /** What the column fills, named the way the record type's panel reads it (no type prefix). */
  field: string;
  /** For a link: the record type it points to, and whether those records are only looked up. */
  linkTo?: { code: string; title: string; existing: boolean };
}

export interface LoadMapType {
  /** The record type's code, or "file" / "skip" for the two groups that are not a record type. */
  key: string;
  title: string;
  singular: string;
  /** Load order, from 1. Null for the file and not-loaded groups. */
  order: number | null;
  /** How deep it sits under its parents in the tree. */
  depth: number;
  /** Distinct values in its identity column: the records the file holds. */
  records: number;
  identifiedBy: string | null;
  /** Record types this one points to, in the file or already on file. */
  parents: { code: string; title: string; inFile: boolean; existing: boolean; via: string[] }[];
  /** Record types in the file that point to this one. */
  children: { code: string; title: string; via: string[] }[];
  columns: LoadMapColumn[];
  pending: number;
}

export interface LoadMap {
  types: LoadMapType[];
  /** Record types with no identity column yet. */
  noIdentity: string[];
  pending: number;
  columns: number;
}

const PLURALS: Record<string, string> = {
  Issuer: 'Issuers',
  Fund: 'Funds',
  Security: 'Securities',
  Position: 'Positions',
  Deal: 'Deals',
  'Cash flow': 'Cash flows',
};

export function recordTypeName(code: string) {
  const label = domainLabel(code);
  return PLURALS[label] || (/(s|x|ch|sh)$/i.test(label) ? `${label}es` : /[^aeiou]y$/i.test(label) ? `${label.slice(0, -1)}ies` : `${label}s`);
}

export function needsDecision(assignment: ColumnAssignment) {
  if (assignment.role === 'ignore') return false;
  if (assignment.suggestion.method === 'manual' || assignment.suggestion.method === 'source_map') return false;
  return assignment.suggestion.confidence < 0.8;
}

function sectionOf(assignment: ColumnAssignment): LoadMapSection {
  switch (assignment.role) {
    case 'identity':
    case 'name':
    case 'alias':
      return 'identity';
    case 'parent':
      return 'link';
    case 'attribute':
      return 'field';
    case 'as_of':
    case 'source':
    case 'filter':
      return 'file';
    default:
      return 'skip';
  }
}

/** The field a column fills, without the record type in front: the panel already names the type. */
function fieldName(assignment: ColumnAssignment, targets: MappingTarget[], nameAsIdentity: Set<string>) {
  if (assignment.role === 'ignore') return 'Not loaded';
  if (assignment.role === 'as_of') return 'As-of date';
  if (assignment.role === 'source') return 'Source';
  if (assignment.role === 'filter') return 'Row filter';
  if (assignment.role === 'identity' && assignment.domainCode && nameAsIdentity.has(assignment.domainCode)) return 'Name';
  if (assignment.role === 'parent') {
    const how = assignment.relationshipCode ? assignment.relationshipCode.replace(/_/g, ' ').toLowerCase() : '';
    return `Link to ${domainLabel(assignment.parentDomainCode)}${how ? ` · ${how.charAt(0).toUpperCase()}${how.slice(1)}` : ''}`;
  }
  const known = targets.find((target) => target.key === targetKey(assignment));
  const label = known?.label || assignment.attributeCode || assignment.role;
  const prefix = `${domainLabel(assignment.domainCode)} · `;
  return label.startsWith(prefix) ? label.slice(prefix.length) : label;
}

export function buildLoadMap(assignments: ColumnAssignment[], targets: MappingTarget[], nameAsIdentity: Set<string>): LoadMap {
  let order: string[] = [];
  let domains: ReturnType<typeof feedMapFromAssignments>['domains'] = [];
  try {
    domains = feedMapFromAssignments(assignments).domains;
    order = domains.length > 0 ? dependencyLoadWaves(domains).flat() : [];
  } catch {
    order = [];
  }
  const columns: LoadMapColumn[] = assignments.map((assignment, index) => {
    const section = sectionOf(assignment);
    return {
      index,
      assignment,
      section,
      pending: needsDecision(assignment),
      field: fieldName(assignment, targets, nameAsIdentity),
      linkTo: section === 'link' && assignment.parentDomainCode
        ? { code: assignment.parentDomainCode, title: recordTypeName(assignment.parentDomainCode), existing: Boolean(assignment.parentExisting) }
        : undefined,
    };
  });

  const inFile = new Set(order);
  // Record types with columns but no identity yet still get a place, after the ones that load.
  for (const column of columns) {
    const code = column.assignment.domainCode;
    if (code && column.section !== 'file' && column.section !== 'skip' && !inFile.has(code)) {
      inFile.add(code);
      order.push(code);
    }
  }

  const sortWithin = (list: LoadMapColumn[]) => {
    const rank: Record<LoadMapSection, number> = { identity: 0, link: 1, field: 2, file: 3, skip: 4 };
    // Identity first, the code before its name, then links, then fields in file order.
    return list.slice().sort((a, b) => rank[a.section] - rank[b.section]
      || (a.section === 'identity' ? (a.assignment.role === 'identity' ? 0 : 1) - (b.assignment.role === 'identity' ? 0 : 1) : 0)
      || a.index - b.index);
  };

  const types: LoadMapType[] = order.map((code, position) => {
    const domain = domains.find((item) => item.domainCode === code);
    const own = columns.filter((column) => column.assignment.domainCode === code && column.section !== 'file' && column.section !== 'skip');
    const identity = assignments.find((assignment) => assignment.sourceColumn === domain?.identityColumn);
    const parentLinks = new Map<string, { via: string[]; existing: boolean }>();
    for (const parent of domain?.parents || []) {
      const entry = parentLinks.get(parent.parentDomainCode) || { via: [], existing: false };
      entry.via.push(parent.column);
      entry.existing = entry.existing || Boolean(parent.existing);
      parentLinks.set(parent.parentDomainCode, entry);
    }
    return {
      key: code,
      title: recordTypeName(code),
      singular: domainLabel(code),
      order: domain?.identityColumn ? position + 1 : null,
      depth: 0,
      records: identity?.distinctCount ?? 0,
      identifiedBy: domain?.identityColumn
        ? `${domain.identityColumn} (${identity ? fieldName(identity, targets, nameAsIdentity) : 'Code'})`
        : null,
      parents: [...parentLinks].map(([parent, link]) => ({ code: parent, title: recordTypeName(parent), inFile: inFile.has(parent), existing: link.existing, via: link.via })),
      children: [],
      columns: sortWithin(own),
      pending: own.filter((column) => column.pending).length,
    };
  });

  // Children list the types that point to them; depth nests a type under the first parent it loads after.
  for (const type of types) {
    for (const parent of type.parents) {
      const target = types.find((item) => item.key === parent.code);
      if (target) target.children.push({ code: type.key, title: type.title, via: parent.via });
    }
  }
  // Types arrive in load order, so each parent's depth is known before its children's.
  for (const type of types) {
    const parents = types.filter((item) => item !== type && type.parents.some((link) => link.code === item.key));
    type.depth = parents.length > 0 ? Math.min(3, Math.max(...parents.map((parent) => parent.depth)) + 1) : 0;
  }
  // The tree reads parent then its children, in load order.
  const ordered: LoadMapType[] = [];
  const place = (type: LoadMapType) => {
    if (ordered.includes(type)) return;
    ordered.push(type);
    for (const child of types.filter((item) => item.depth === type.depth + 1 && item.parents.some((link) => link.code === type.key))) place(child);
  };
  for (const type of types.filter((item) => item.depth === 0)) place(type);
  for (const type of types) place(type);

  const fileColumns = columns.filter((column) => column.section === 'file');
  const skipped = columns.filter((column) => column.section === 'skip');
  const groups: LoadMapType[] = [];
  if (fileColumns.length > 0) {
    groups.push({ key: 'file', title: 'Applies to the whole load', singular: 'Load', order: null, depth: 0, records: 0, identifiedBy: null, parents: [], children: [], columns: fileColumns, pending: fileColumns.filter((column) => column.pending).length });
  }
  if (skipped.length > 0) {
    groups.push({ key: 'skip', title: 'Not loaded', singular: 'Not loaded', order: null, depth: 0, records: 0, identifiedBy: null, parents: [], children: [], columns: skipped, pending: 0 });
  }
  return {
    types: [...ordered, ...groups],
    noIdentity: ordered.filter((type) => type.order === null).map((type) => type.key),
    pending: columns.filter((column) => column.pending).length,
    columns: columns.length,
  };
}

export interface LoadMapRecord {
  key: string;
  /** Rows of the file that fill this record. */
  rows: number;
  values: Record<string, string>;
}

/**
 * The records a record type gets from the rows read so far, one per identity value, with
 * each column's value cleaned up as the load will clean it. The first non-blank value wins,
 * as the load keeps the first row's value for a record.
 */
export function recordsFromRows(type: LoadMapType, rows: Record<string, string>[], limit = 200): LoadMapRecord[] {
  const identity = type.columns.find((column) => column.assignment.role === 'identity');
  if (!identity) return [];
  const shown = type.columns.filter((column) => column.section !== 'file' && column.section !== 'skip');
  const records = new Map<string, LoadMapRecord>();
  for (const row of rows) {
    const raw = row[identity.assignment.sourceColumn] ?? '';
    const key = clean(raw, identity.assignment);
    if (!key) continue;
    let record = records.get(key);
    if (!record) {
      if (records.size >= limit) continue;
      record = { key, rows: 0, values: {} };
      records.set(key, record);
    }
    record.rows += 1;
    for (const column of shown) {
      const name = column.assignment.sourceColumn;
      if (record.values[name]) continue;
      const value = clean(row[name] ?? '', column.assignment);
      if (value) record.values[name] = value;
    }
  }
  return [...records.values()];
}

function clean(value: string, assignment: ColumnAssignment) {
  if (!value) return '';
  try {
    return previewTransform(value, assignment.transform).trim();
  } catch {
    return value.trim();
  }
}

export interface LoadMapReview {
  domains: { domainCode: string; distinctEntities: number; created: number; matched: number; failed: number }[];
}

/**
 * What the Columns and Records tabs of one record type tell the assistant: the story the
 * panel shows, built from the same map the panel draws.
 */
export function loadMapTabs(map: LoadMap, selected: LoadMapType | null, records: LoadMapRecord[] | null, review: LoadMapReview | null) {
  const typeSummary = map.types.map((type) => ({
    recordType: type.title,
    loadOrder: type.order,
    records: type.records || undefined,
    columns: type.columns.length,
    toDecide: type.pending || undefined,
    linksTo: type.parents.map((parent) => `${parent.title}${parent.inFile ? '' : ' (already on file)'} via ${parent.via.join(', ')}`),
  }));
  const reviewed = selected ? review?.domains.find((domain) => domain.domainCode === selected.key) : undefined;
  return {
    columns: {
      label: 'Columns',
      purpose: 'Where each column of the file goes on the chosen record type: the field it fills, how it is cleaned up, and which columns still need a decision.',
      howToRead: 'The tree lists every record type the file fills, in load order: a parent loads before the records that point to it. Identity columns find or make the record; link columns point it to a parent record; field columns fill its values. A column marked to decide was matched with low confidence.',
      data: selected ? {
        recordTypes: typeSummary,
        selected: selected.title,
        identifiedBy: selected.identifiedBy,
        records: selected.records,
        columns: selected.columns.slice(0, 120).map((column) => ({
          column: column.assignment.sourceColumn,
          section: column.section,
          field: column.field,
          cleanUp: column.assignment.transform.kind,
          samples: column.assignment.samples.slice(0, 3),
          toDecide: column.pending || undefined,
          why: column.assignment.suggestion.reason || undefined,
        })),
      } : null,
    },
    records: {
      label: 'Records',
      purpose: 'The records of the chosen type that the file makes or updates, one row each, with the values the load will store.',
      howToRead: 'Each row is one record, found by its identity value; Rows is how many rows of the file fill it. Values are cleaned up the way the load cleans them. New and matched counts come from the review and appear once it has run.',
      data: selected && records ? {
        selected: selected.title,
        records: records.length,
        ...(reviewed ? { newRecords: reviewed.created, matchedOnFile: reviewed.matched, failed: reviewed.failed } : {}),
        rows: records.slice(0, 60).map((record) => ({ record: record.key, rows: record.rows, ...Object.fromEntries(selected.columns.filter((column) => record.values[column.assignment.sourceColumn]).slice(0, 20).map((column) => [column.field, record.values[column.assignment.sourceColumn]])) })),
      } : null,
    },
  };
}
