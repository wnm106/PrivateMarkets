import { domainLabel, singularRelationshipCodes, type ParentLinkCount, type ParentRelationshipType } from './parent-entities';

export interface RelatedEntityRef {
  entityId?: string | null;
  domainCode?: string | null;
  relationshipCode?: string | null;
  members?: Array<{ entityId?: string | null; domainCode?: string | null }> | null;
}

export interface RelationshipGrid {
  side: 'parent' | 'child';
  domainCode: string;
  entityIds: string[];
}

/**
 * The Relationships tab reads a record the way people read it: its PARENTS are the
 * records it points at (its issuer, its fund, the statement period it is struck at),
 * and its CHILDREN are the records that point at it (its positions, its securities,
 * its capital structures).
 *
 * The stored link names the other way round: `parent_entity_id` points at
 * `child_entity_id`, so the referencer is stored as the parent. That is also the
 * direction the compliance and calculation engines walk, so the stored rows keep it.
 * This only swaps the two sides for display. A composite's constituents are shown on
 * the composite's own page, not on the records that reference it, so a security does
 * not list the fund of the position that holds it.
 */
export function classifyRecordRelationships(
  _domainCode: string,
  parents: RelatedEntityRef[],
  children: RelatedEntityRef[],
): { parents: RelatedEntityRef[]; children: RelatedEntityRef[] } {
  const withoutCompositeMembers = (rows: RelatedEntityRef[]) => rows.map((row) => ({ ...row, members: [] }));
  return {
    parents: withoutCompositeMembers(children),
    children: withoutCompositeMembers(parents),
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
