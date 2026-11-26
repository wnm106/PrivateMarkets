/**
 * Who must act on a record or a domain. The queries, and the pure helpers the
 * Responsibilities page uses to build its tree and describe what it shows.
 */

import { nestDomainLinks, type DomainNavItem } from './domain-nav';

export interface Responsibility {
  id: string;
  clientId: string;
  subjectType: 'ENTITY' | 'DOMAIN' | string;
  entityId: string | null;
  entityName: string | null;
  domainCode: string | null;
  includeChildren: boolean;
  activityCode: string | null;
  activityName: string | null;
  userId: string | null;
  userName: string | null;
  roleCode: string | null;
  roleName: string | null;
  isBackup: boolean;
  note: string | null;
  isMine: boolean;
  canManage: boolean;
  createdAt: string | null;
}

export interface ResponsibilityChoices {
  clientId: string | null;
  canManage: boolean;
  people: Array<{ id: string; name: string }>;
  roles: Array<{ code: string; name: string }>;
  activities: Array<{ code: string; name: string; description?: string | null }>;
}

export const RESPONSIBILITY_FIELDS = `
  id clientId subjectType entityId entityName domainCode includeChildren activityCode activityName
  userId userName roleCode roleName isBackup note isMine canManage createdAt
`;

export const RESPONSIBILITIES_QUERY = `
  query Responsibilities($entityId: ID, $domainCode: String, $mine: Boolean) {
    responsibilities(entityId: $entityId, domainCode: $domainCode, mine: $mine) { ${RESPONSIBILITY_FIELDS} }
    responsibilityChoices { clientId canManage people roles activities }
  }
`;

/** One record: who is responsible now (the nearest assignment wins), and what is named on the record itself. */
export const RECORD_RESPONSIBILITY_QUERY = `
  query RecordResponsibility($entityId: ID!) {
    responsibleForEntity(entityId: $entityId) { userId name isBackup }
    responsibilities(entityId: $entityId) { ${RESPONSIBILITY_FIELDS} }
    responsibilityChoices { clientId canManage people roles activities }
  }
`;

export interface ResponsiblePerson {
  userId: string;
  name: string;
  isBackup: boolean;
}

/**
 * Where the people responsible now come from. The nearest assignment wins, so
 * anything named on the record itself decides it; otherwise it is a record
 * above it (a fund above a position, an issuer above a security) or its domain.
 */
export function responsibleSource(people: readonly ResponsiblePerson[], here: readonly Responsibility[]): 'NONE' | 'HERE' | 'ABOVE' {
  if (here.length > 0) return 'HERE';
  return people.length > 0 ? 'ABOVE' : 'NONE';
}

/** A new assignment on one record, with the record already chosen. */
export function recordDraft(entityId: string, entityName: string): ResponsibilityDraft {
  return { ...emptyDraft(), subjectType: 'ENTITY', entityId, entityName };
}

export const RESPONSIBILITY_CHOICES_QUERY = `
  query ResponsibilityChoices($clientId: ID) { responsibilityChoices(clientId: $clientId) { clientId canManage people roles activities } }
`;

export const SAVE_RESPONSIBILITY = `
  mutation SaveResponsibility($input: SaveResponsibilityInput!) {
    saveResponsibility(input: $input) { responsibility { ${RESPONSIBILITY_FIELDS} } errors { field message code } }
  }
`;

export const DELETE_RESPONSIBILITY = `
  mutation DeleteResponsibility($id: ID!) { deleteResponsibility(id: $id) { success errors { field message code } } }
`;

/** The assignments one person holds, by name or through a role. `mine` asks for the caller's own. */
export const PERSON_RESPONSIBILITIES_QUERY = `
  query PersonResponsibilities($userId: ID, $mine: Boolean) {
    responsibilities(userId: $userId, mine: $mine) { ${RESPONSIBILITY_FIELDS} }
    responsibilityChoices { clientId canManage people roles activities }
  }
`;

/** One page of the entities of one type, for the tree. */
export const TREE_RECORDS_QUERY = `
  query ResponsibilityTreeRecords($domainCode: String!, $first: Int!, $after: String) {
    entities(filter: { domainCode: $domainCode, isActive: true }, pagination: { first: $first, after: $after }) {
      edges { node { id entityCode entityName } }
      pageInfo { hasNextPage endCursor }
      totalCount
    }
  }
`;

export const TREE_SEARCH_QUERY = `
  query ResponsibilityTreeSearch($query: String!, $limit: Int!) {
    searchEntities(query: $query, limit: $limit) { id entityName domainCode domainName }
  }
`;

/** One entity for the panel: who is responsible now, what is named on it, and what is named on its type. */
export const ENTITY_DETAIL_QUERY = `
  query ResponsibilityEntityDetail($entityId: ID!, $domainCode: String!) {
    responsibleForEntity(entityId: $entityId) { userId name isBackup }
    here: responsibilities(entityId: $entityId) { ${RESPONSIBILITY_FIELDS} }
    onType: responsibilities(domainCode: $domainCode) { ${RESPONSIBILITY_FIELDS} }
  }
`;

export const TYPE_DETAIL_QUERY = `
  query ResponsibilityTypeDetail($domainCode: String!) {
    here: responsibilities(domainCode: $domainCode) { ${RESPONSIBILITY_FIELDS} }
  }
`;

/** The row chosen in the tree: an entity type (id is its code) or an entity. */
export interface TreeTarget {
  subjectType: 'ENTITY' | 'DOMAIN';
  id: string;
  name: string;
  domainCode: string;
  typeName: string;
}

/** Where an assignment sits in the tree. */
export function rowTarget(row: Responsibility, typeName?: string): TreeTarget {
  const code = (row.domainCode || '').toUpperCase();
  const type = typeName || code;
  return row.subjectType === 'DOMAIN'
    ? { subjectType: 'DOMAIN', id: code, name: type, domainCode: code, typeName: type }
    : { subjectType: 'ENTITY', id: row.entityId || '', name: row.entityName || 'An entity', domainCode: code, typeName: type };
}

/** A new assignment on the chosen row. */
export function assignmentDraft(target: TreeTarget, userId = ''): ResponsibilityDraft {
  const entity = target.subjectType === 'ENTITY';
  return {
    ...emptyDraft(),
    subjectType: target.subjectType,
    entityId: entity ? target.id : '',
    entityName: entity ? target.name : '',
    domainCode: entity ? '' : target.domainCode,
    userId,
  };
}

/** An assignment opened for change. Saving the same holder and activity updates it. */
export function editDraft(target: TreeTarget, row: Responsibility): ResponsibilityDraft {
  return {
    ...assignmentDraft(target, row.userId || ''),
    holderKind: row.userId ? 'PERSON' : 'ROLE',
    roleCode: row.roleCode || '',
    activityCode: row.activityCode || '',
    isBackup: row.isBackup,
    includeChildren: row.includeChildren,
    note: row.note || '',
  };
}

/** Where the signed-in person stands on the chosen row. Null until they are known. */
export function standing(options: {
  subjectType: 'ENTITY' | 'DOMAIN';
  userId: string | null;
  people: readonly ResponsiblePerson[];
  here: readonly Responsibility[];
}): { responsible: boolean; text: string } | null {
  const { subjectType, userId, people, here } = options;
  const named = here.filter((row) => row.isMine);
  if (subjectType === 'DOMAIN') {
    if (named.length === 0) return { responsible: false, text: 'You are not assigned to this entity type.' };
    return { responsible: true, text: named.every((row) => row.isBackup) ? 'You are a backup for this entity type.' : 'You are assigned to this entity type.' };
  }
  if (!userId) return null;
  const me = people.find((person) => person.userId === userId);
  if (!me) {
    return { responsible: false, text: named.length > 0 ? 'You are named here, but you are not among those responsible now.' : 'You are not responsible for this entity.' };
  }
  const role = me.isBackup ? 'You are a backup for this entity' : 'You are responsible for this entity';
  return { responsible: true, text: `${role}, ${named.length > 0 ? 'named on it' : 'from above it or from its type'}.` };
}

/** An entity as the tree lists it, with what is assigned on it. */
export interface TreeRecord {
  entityId: string;
  entityName: string;
  rows: Responsibility[];
}

/** An entity type in the tree: what is assigned on the type, and its entities worth showing. */
export interface TreeType<T extends DomainNavItem = DomainNavItem> {
  domain: T;
  depth: number;
  showGroup: boolean;
  typeRows: Responsibility[];
  /** Entities with an assignment, and search matches. The rest are read when the type is opened. */
  records: TreeRecord[];
}

export interface SearchedRecord {
  id: string;
  entityName: string;
  domainCode: string;
  domainName?: string;
}

function byHolder(a: Responsibility, b: Responsibility): number {
  return (
    Number(a.isBackup) - Number(b.isBackup) ||
    (a.activityName || '').localeCompare(b.activityName || '') ||
    holderLabel(a).localeCompare(holderLabel(b))
  );
}

/**
 * The tree of entity types and their entities. `assignedOnly` keeps just what
 * carries one of the rows given, for one person's view. A search keeps the types
 * whose name matches and the entities that match, from the assigned ones and the
 * search results passed in. A type that has assignments but is not in the
 * catalog is still listed, so no assignment is ever hidden.
 */
export function buildResponsibilityTree<T extends DomainNavItem>(options: {
  domains: readonly T[];
  rows: readonly Responsibility[];
  assignedOnly?: boolean;
  query?: string;
  matches?: readonly SearchedRecord[];
}): Array<TreeType<T | DomainNavItem>> {
  const { domains, rows, assignedOnly = false, matches = [] } = options;
  const query = (options.query || '').trim().toLowerCase();

  const typeRows = new Map<string, Responsibility[]>();
  const records = new Map<string, Map<string, TreeRecord>>();
  const recordFor = (code: string, entityId: string, entityName: string): TreeRecord => {
    const inType = records.get(code) || new Map<string, TreeRecord>();
    records.set(code, inType);
    const record = inType.get(entityId) || { entityId, entityName, rows: [] };
    inType.set(entityId, record);
    return record;
  };
  for (const row of rows) {
    const code = (row.domainCode || '').toUpperCase();
    if (row.subjectType === 'DOMAIN') typeRows.set(code, [...(typeRows.get(code) || []), row]);
    else if (row.entityId) recordFor(code, row.entityId, row.entityName || 'A record').rows.push(row);
  }

  const catalog: Array<T | DomainNavItem> = [...domains];
  const known = new Set(domains.map((domain) => domain.code.toUpperCase()));
  const addType = (code: string, name: string) => {
    if (known.has(code)) return;
    known.add(code);
    catalog.push({ code, name, groupName: 'Other', groupOrder: Number.MAX_SAFE_INTEGER, displayOrder: 0, parentCode: null });
  };
  for (const code of [...typeRows.keys(), ...records.keys()]) addType(code, code || 'Unknown type');

  // Entities the search keeps: assigned ones by name, then the results passed in.
  const kept = new Map<string, TreeRecord[]>();
  for (const [code, inType] of records) {
    kept.set(code, [...inType.values()].filter((record) => !query || record.entityName.toLowerCase().includes(query)));
  }
  if (query && !assignedOnly) {
    for (const match of matches) {
      const code = match.domainCode.toUpperCase();
      addType(code, match.domainName || code);
      const list = kept.get(code) || [];
      kept.set(code, list);
      if (!list.some((record) => record.entityId === match.id)) {
        list.push(records.get(code)?.get(match.id) || { entityId: match.id, entityName: match.entityName, rows: [] });
      }
    }
  }

  const typeMatches = (domain: DomainNavItem) =>
    domain.name.toLowerCase().includes(query) || domain.code.toLowerCase().includes(query);
  const shown = catalog.filter((domain) => {
    const code = domain.code.toUpperCase();
    const assigned = typeRows.has(code) || records.has(code);
    if (assignedOnly && !assigned) return false;
    if (!query) return true;
    return typeMatches(domain) || (kept.get(code)?.length || 0) > 0;
  });

  return nestDomainLinks(shown).map(({ domain, depth, showGroup }) => {
    const code = domain.code.toUpperCase();
    // A type found by its own name keeps all its assigned entities.
    const list = query && typeMatches(domain) && !(kept.get(code)?.length)
      ? [...(records.get(code)?.values() || [])]
      : kept.get(code) || [];
    return {
      domain,
      depth,
      showGroup,
      typeRows: [...(typeRows.get(code) || [])].sort(byHolder),
      records: list
        .map((record) => ({ ...record, rows: [...record.rows].sort(byHolder) }))
        .sort((a, b) => Number(b.rows.length > 0) - Number(a.rows.length > 0) || a.entityName.localeCompare(b.entityName)),
    };
  });
}

/** How many entity types and entities a set of assignments names. */
export function assignmentCounts(rows: readonly Responsibility[]): { types: number; entities: number } {
  const types = new Set(rows.filter((row) => row.subjectType === 'DOMAIN').map((row) => (row.domainCode || '').toUpperCase()));
  const entities = new Set(rows.filter((row) => row.subjectType !== 'DOMAIN' && row.entityId).map((row) => row.entityId));
  return { types: types.size, entities: entities.size };
}

/** The person or the role a row names. */
export function holderLabel(row: Pick<Responsibility, 'userId' | 'userName' | 'roleCode' | 'roleName'>): string {
  if (row.userId) return row.userName || 'Unnamed person';
  return `Anyone with the role ${row.roleName || row.roleCode || 'unknown'}`;
}

/** What a row covers, in a few words. */
export function coverageLabel(row: Pick<Responsibility, 'subjectType' | 'includeChildren' | 'activityName' | 'activityCode'>): string {
  const activity = row.activityName || row.activityCode || 'Every activity';
  if (row.subjectType === 'DOMAIN') return activity;
  return `${activity} · ${row.includeChildren ? 'this record and the records under it' : 'this record only'}`;
}

export interface ResponsibilityDraft {
  subjectType: 'ENTITY' | 'DOMAIN';
  entityId: string;
  entityName: string;
  domainCode: string;
  activityCode: string;
  holderKind: 'PERSON' | 'ROLE';
  userId: string;
  roleCode: string;
  isBackup: boolean;
  includeChildren: boolean;
  note: string;
}

export function emptyDraft(): ResponsibilityDraft {
  return {
    subjectType: 'ENTITY',
    entityId: '',
    entityName: '',
    domainCode: '',
    activityCode: '',
    holderKind: 'PERSON',
    userId: '',
    roleCode: '',
    isBackup: false,
    includeChildren: true,
    note: '',
  };
}

/** Why a draft cannot be saved yet, or null when it can. */
export function draftProblem(draft: ResponsibilityDraft): string | null {
  if (draft.subjectType === 'ENTITY' && !draft.entityId) return 'Search for the record this is about and choose it.';
  if (draft.subjectType === 'DOMAIN' && !draft.domainCode) return 'Choose the domain this is about.';
  if (draft.holderKind === 'PERSON' && !draft.userId) return 'Choose the person who is responsible.';
  if (draft.holderKind === 'ROLE' && !draft.roleCode) return 'Choose the role that is responsible.';
  return null;
}

/** The mutation input for a draft. */
export function draftInput(draft: ResponsibilityDraft, clientId: string | null) {
  const entity = draft.subjectType === 'ENTITY';
  return {
    subjectType: draft.subjectType,
    entityId: entity ? draft.entityId : null,
    domainCode: entity ? null : draft.domainCode,
    activityCode: draft.activityCode || null,
    userId: draft.holderKind === 'PERSON' ? draft.userId : null,
    roleCode: draft.holderKind === 'ROLE' ? draft.roleCode : null,
    isBackup: draft.isBackup,
    includeChildren: entity ? draft.includeChildren : true,
    note: draft.note.trim() || null,
    clientId: entity ? null : clientId,
  };
}
