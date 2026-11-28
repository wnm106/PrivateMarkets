/**
 * What an `entities` or `entity` query asks for, so the resolver reads only
 * that from entity_master. Each of the view's relationship arrays costs about as much
 * as the rest of the row: every array joins entity_relationships and
 * master_entities again, and row security rebuilds its set of readable ids
 * for each of those joins. An exact count runs the whole view a second time.
 *
 * Without resolver info (an internal call), everything is read, as before.
 */
import type { FragmentDefinitionNode, GraphQLResolveInfo, SelectionSetNode } from 'graphql';

export interface EntityListSelection {
  parentRelationships: boolean;
  childRelationships: boolean;
  totalCount: boolean;
}

export const FULL_ENTITY_LIST_SELECTION: EntityListSelection = {
  parentRelationships: true,
  childRelationships: true,
  totalCount: true,
};

/** Entity fields whose resolvers read the relationship arrays off the node. */
const READS_BOTH_RELATIONSHIPS = new Set(['effectiveTemplate']);

type Fragments = Record<string, FragmentDefinitionNode>;

/** The names of the fields selected directly in a selection set, through fragments. */
function fieldNames(set: SelectionSetNode | undefined, fragments: Fragments, seen = new Set<string>()): Map<string, SelectionSetNode[]> {
  const fields = new Map<string, SelectionSetNode[]>();
  const add = (name: string, child?: SelectionSetNode) => {
    const list = fields.get(name) || [];
    if (child) list.push(child);
    fields.set(name, list);
  };
  for (const selection of set?.selections || []) {
    if (selection.kind === 'Field') {
      add(selection.name.value, selection.selectionSet);
    } else {
      const inner = selection.kind === 'InlineFragment'
        ? selection.selectionSet
        : seen.has(selection.name.value) ? undefined : fragments[selection.name.value]?.selectionSet;
      if (selection.kind === 'FragmentSpread') seen.add(selection.name.value);
      for (const [name, children] of fieldNames(inner, fragments, seen)) {
        if (!children.length) add(name);
        for (const child of children) add(name, child);
      }
    }
  }
  return fields;
}

function merged(sets: SelectionSetNode[]): SelectionSetNode {
  return { kind: 'SelectionSet' as SelectionSetNode['kind'], selections: sets.flatMap((set) => set.selections) };
}

/**
 * Which costly parts of an entity list the query selects: the relationship
 * arrays on `edges.node`, and `totalCount`.
 */
export function entityListSelection(info?: Pick<GraphQLResolveInfo, 'fieldNodes' | 'fragments'> | null): EntityListSelection {
  if (!info?.fieldNodes?.length) return FULL_ENTITY_LIST_SELECTION;
  const fragments = info.fragments || {};
  const top = fieldNames(merged(info.fieldNodes.map((node) => node.selectionSet).filter(Boolean) as SelectionSetNode[]), fragments);
  const nodeSets: SelectionSetNode[] = [];
  for (const edges of top.get('edges') || []) {
    nodeSets.push(...(fieldNames(edges, fragments).get('node') || []));
  }
  return { ...relationshipsSelected(fieldNames(merged(nodeSets), fragments)), totalCount: top.has('totalCount') };
}

function relationshipsSelected(nodeFields: Map<string, SelectionSetNode[]>): Omit<EntityListSelection, 'totalCount'> {
  const both = [...READS_BOTH_RELATIONSHIPS].some((name) => nodeFields.has(name));
  return {
    parentRelationships: both || nodeFields.has('parentRelationships'),
    childRelationships: both || nodeFields.has('childRelationships'),
  };
}

/** Which relationship arrays a single-record query (`entity`) selects. */
export function entitySelection(info?: Pick<GraphQLResolveInfo, 'fieldNodes' | 'fragments'> | null): EntityListSelection {
  if (!info?.fieldNodes?.length) return FULL_ENTITY_LIST_SELECTION;
  const sets = info.fieldNodes.map((node) => node.selectionSet).filter(Boolean) as SelectionSetNode[];
  return { ...relationshipsSelected(fieldNames(merged(sets), info.fragments || {})), totalCount: false };
}

const BASE_COLUMNS = [
  'entity_id', 'entity_code', 'entity_name', 'domain_code', 'template_id', 'domain_name', 'template_name',
  'description', 'is_active', 'attributes', 'metadata', 'created_at', 'updated_at',
];

/** The entity_master columns to select for a selection. */
export function entityListColumns(selection: EntityListSelection): string {
  if (selection.parentRelationships && selection.childRelationships) return '*';
  return [
    ...BASE_COLUMNS,
    ...(selection.parentRelationships ? ['parent_relationships'] : []),
    ...(selection.childRelationships ? ['child_relationships'] : []),
  ].join(',');
}
