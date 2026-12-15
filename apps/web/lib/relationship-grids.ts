import { domainLabel, singularRelationshipCodes, type ParentLinkCount, type ParentRelationshipType } from './parent-entities';

export interface RelatedEntityRef {
  entityId?: string | null;
  domainCode?: string | null;
  relationshipCode?: string | null;
  /** The link type's cardinality from relationship metadata. */
  cardinality?: string | null;
  members?: Array<{ entityId?: string | null; domainCode?: string | null }> | null;
}

export interface RelationshipGrid {
  side: 'parent' | 'child';
  domainCode: string;
  entityIds: string[];
}

/**
 * The Relationships tab reads a record the way people read it: its PARENTS are the
 * records it belongs to (its issuer, its fund, the statement period it is struck at),
 * and its CHILDREN are the records that belong to it (its positions, its cash flows,
 * a CLO fund's note classes and accounts).
 *
 * Most links are stored from the record that points at the other one, and marked
 * MANY_TO_ONE: `parent_entity_id` is the position, `child_entity_id` its fund. Those
 * (and ONE_TO_ONE links, such as a deal pointing at its issuer) swap sides for display.
 * A ONE_TO_MANY link is stored from the owning side: the fund is `parent_entity_id` and
 * each CLO account a `child_entity_id`. It already reads the way people read it, so it
 * keeps its stored side. The stored rows are never changed: the compliance and
 * calculation engines walk them as stored.
 *
 * A composite's constituents are shown on the composite's own page, not on the records
 * that reference it, so a security does not list the fund of the position that holds it.
 */
export function classifyRecordRelationships(
  _domainCode: string,
  parents: RelatedEntityRef[],
  children: RelatedEntityRef[],
): { parents: RelatedEntityRef[]; children: RelatedEntityRef[] } {
  const ownedFromStoredParent = (row: RelatedEntityRef) =>
    (row.cardinality || '').trim().toUpperCase() === 'ONE_TO_MANY';
  const withoutCompositeMembers = (rows: RelatedEntityRef[]) => rows.map((row) => ({ ...row, members: [] }));
  return {
    parents: withoutCompositeMembers([
      ...children.filter((row) => !ownedFromStoredParent(row)),
      ...parents.filter(ownedFromStoredParent),
    ]),
    children: withoutCompositeMembers([
      ...parents.filter((row) => !ownedFromStoredParent(row)),
      ...children.filter(ownedFromStoredParent),
    ]),
  };
}

/** Keep related records only when this entity type has one of them. */
export function singularRelatedRefs(
  domainCode: string,
  rows: RelatedEntityRef[],
  relationships: ParentRelationshipType[],
  linkCounts: ParentLinkCount[] = [],
  onlyDomains: string[] = [],
): RelatedEntityRef[] {
  const allowed = singularRelationshipCodes(domainCode, relationships, linkCounts, onlyDomains);
  return rows.filter((row) => allowed.has((row.relationshipCode || '').trim().toUpperCase()));
}

/** One grid per related entity type. Parent types come first, then child types. */
export function relationshipGrids(
  parents: RelatedEntityRef[],
  children: RelatedEntityRef[],
  excludeEntityId?: string | null,
): RelationshipGrid[] {
  const parentGroups = collectSide(parents, 'parent', excludeEntityId);
  const childGroups = collectSide(children, 'child', excludeEntityId);
  return [...parentGroups, ...childGroups];
}

/** Parent types stay ahead of child types. Within a side, grids follow the entity type name. */
export function orderRelationshipGrids(
  grids: RelationshipGrid[],
  names: Record<string, string> = {},
): RelationshipGrid[] {
  const label = (code: string) => names[code] || names[code.toUpperCase()] || domainLabel(code);
  return [...grids].sort((a, b) => {
    if (a.side !== b.side) return a.side === 'parent' ? -1 : 1;
    return label(a.domainCode).localeCompare(label(b.domainCode)) || a.domainCode.localeCompare(b.domainCode);
  });
}

function collectSide(
  rows: RelatedEntityRef[],
  side: RelationshipGrid['side'],
  excludeEntityId?: string | null,
): RelationshipGrid[] {
  const groups = new Map<string, RelationshipGrid>();
  const add = (domainCode?: string | null, entityId?: string | null) => {
    const domain = (domainCode || '').trim().toUpperCase();
    const id = (entityId || '').trim();
    if (!domain || !id || (excludeEntityId && id === excludeEntityId)) return;
    let group = groups.get(domain);
    if (!group) {
      group = { side, domainCode: domain, entityIds: [] };
      groups.set(domain, group);
    }
    if (!group.entityIds.includes(id)) group.entityIds.push(id);
  };
  for (const row of rows) {
    add(row.domainCode, row.entityId);
    for (const member of row.members || []) add(member.domainCode, member.entityId);
  }
  return [...groups.values()].sort((a, b) => a.domainCode.localeCompare(b.domainCode));
}
