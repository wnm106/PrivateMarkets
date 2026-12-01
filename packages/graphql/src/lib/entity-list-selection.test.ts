import { describe, expect, it } from 'vitest';
// The CommonJS build: the same graphql copy @graphql-tools uses under vitest.
import { parse } from 'graphql/index.js';
import type { FieldNode, FragmentDefinitionNode, OperationDefinitionNode } from 'graphql';
import { FULL_ENTITY_LIST_SELECTION, entityListColumns, entityListSelection, entitySelection } from './entity-list-selection';

/** Resolver info for the first top-level field of a query. */
function infoFor(source: string) {
  const document = parse(source);
  const operation = document.definitions.find((definition) => definition.kind === 'OperationDefinition') as OperationDefinitionNode;
  const fragments: Record<string, FragmentDefinitionNode> = {};
  for (const definition of document.definitions) {
    if (definition.kind === 'FragmentDefinition') fragments[definition.name.value] = definition;
  }
  return { fieldNodes: [operation.selectionSet.selections[0] as FieldNode], fragments };
}

describe('entity list selection', () => {
  it('reads everything when there is no resolver info', () => {
    expect(entityListSelection(undefined)).toEqual(FULL_ENTITY_LIST_SELECTION);
    expect(entityListColumns(FULL_ENTITY_LIST_SELECTION)).toBe('*');
  });

  it('skips the relationship arrays and the count when the query does not ask for them', () => {
    const selection = entityListSelection(infoFor(`{ entities { edges { node { id entityName attributes } } pageInfo { hasNextPage } } }`));
    expect(selection).toEqual({ parentRelationships: false, childRelationships: false, totalCount: false });
    const columns = entityListColumns(selection);
    expect(columns).not.toContain('relationships');
    expect(columns.split(',')).toContain('attributes');
  });

  it('reads one side when only that side is selected', () => {
    const selection = entityListSelection(infoFor(`{ periods: entities { totalCount edges { node { id childRelationships { childEntityId } } } } }`));
    expect(selection).toEqual({ parentRelationships: false, childRelationships: true, totalCount: true });
    expect(entityListColumns(selection).split(',')).toContain('child_relationships');
    expect(entityListColumns(selection)).not.toContain('parent_relationships');
  });

  it('follows named and inline fragments', () => {
    const selection = entityListSelection(infoFor(`
      query { entities { ...List } }
      fragment List on EntityConnection { totalCount edges { node { ...Node ... on Entity { childRelationships { childEntityId } } } } }
      fragment Node on Entity { id parentRelationships { parentEntityId } }
    `));
    expect(selection).toEqual({ parentRelationships: true, childRelationships: true, totalCount: true });
  });

  it('reads a single record without its relationship arrays when only attributes are asked for', () => {
    const lean = entitySelection(infoFor(`{ deal: entity(id: "x") { attributes } }`));
    expect(lean.parentRelationships || lean.childRelationships).toBe(false);
    const linked = entitySelection(infoFor(`{ entity(id: "x") { id parentRelationships { members { entityId } } } }`));
    expect(linked).toMatchObject({ parentRelationships: true, childRelationships: false });
    expect(entitySelection(undefined)).toEqual(FULL_ENTITY_LIST_SELECTION);
  });

  it('reads both arrays for fields whose resolvers use them', () => {
    const selection = entityListSelection(infoFor(`{ entities { edges { node { id effectiveTemplate { templateCode } } } } }`));
    expect(selection.parentRelationships && selection.childRelationships).toBe(true);
  });
});
