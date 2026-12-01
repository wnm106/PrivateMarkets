import { describe, expect, it } from 'vitest';
import { chooseRelationship, relationshipEndpoints, type RelationshipTypeRow } from './load-order';

// Two types connect positions and securities, and two connect securities and issuers. Every stored link
// uses the required one, so a load must too, or the same link ends up under two types.
const types: RelationshipTypeRow[] = [
  { relationship_code: 'POSITION_SECURITY', parent_domain_code: 'POSITION', child_domain_code: 'SECURITY', is_required: true },
  { relationship_code: 'SECURITY_POSITION', parent_domain_code: 'SECURITY', child_domain_code: 'POSITION', is_required: false },
  { relationship_code: 'SECURITY_ISSUER', parent_domain_code: 'SECURITY', child_domain_code: 'ISSUER', is_required: true },
  { relationship_code: 'ISSUER_SECURITY', parent_domain_code: 'ISSUER', child_domain_code: 'SECURITY', is_required: false },
  { relationship_code: 'FUND_PARENT', parent_domain_code: 'FUND', child_domain_code: 'FUND', is_required: false },
  { relationship_code: 'DEAL_FUND', parent_domain_code: 'DEAL', child_domain_code: 'FUND', is_required: false },
];

describe('chooseRelationship', () => {
  it('uses the type a map names', () => {
    expect(chooseRelationship('POSITION', 'SECURITY', types, 'SECURITY_POSITION')?.relationship_code).toBe('SECURITY_POSITION');
    expect(chooseRelationship('POSITION', 'SECURITY', types, 'NO_SUCH_TYPE')).toBeNull();
  });

  it('otherwise prefers the type that makes the parent required, whichever way it points', () => {
    expect(chooseRelationship('POSITION', 'SECURITY', types)?.relationship_code).toBe('POSITION_SECURITY');
    expect(chooseRelationship('SECURITY', 'ISSUER', types)?.relationship_code).toBe('SECURITY_ISSUER');
  });

  it('falls back to the type whose parent is the referenced record', () => {
    expect(chooseRelationship('FUND', 'DEAL', types)?.relationship_code).toBe('DEAL_FUND');
  });

  it('writes the endpoints the catalog says, so a position is the parent of its security', () => {
    const type = chooseRelationship('POSITION', 'SECURITY', types)!;
    expect(relationshipEndpoints(type, 'POSITION', 'p1', 'SECURITY', 's1')).toEqual({ parentEntityId: 'p1', childEntityId: 's1' });
  });
});
