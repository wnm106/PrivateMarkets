import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyRecordRelationships, orderRelationshipGrids, relationshipGrids, singularRelatedRefs } from './relationship-grids';

describe('relationshipGrids', () => {
  it('lists parent types before child types', () => {
    const grids = relationshipGrids(
      [{ entityId: 'f1', domainCode: 'fund' }],
      [
        { entityId: 'p1', domainCode: 'POSITION' },
        { entityId: 's1', domainCode: 'security' },
      ],
    );
    assert.deepEqual(grids.map((grid) => `${grid.side}:${grid.domainCode}`), [
      'parent:FUND',
      'child:POSITION',
      'child:SECURITY',
    ]);
  });

  it('keeps one row per entity and gives members their own type grid', () => {
    const grids = relationshipGrids(
      [{
        entityId: 'f1',
        domainCode: 'FUND',
        members: [
          { entityId: 'f1', domainCode: 'FUND' },
          { entityId: 'i1', domainCode: 'INVESTOR' },
        ],
      }],
      [],
    );
    assert.deepEqual(
      grids.map((grid) => [grid.domainCode, grid.entityIds]),
      [
        ['FUND', ['f1']],
        ['INVESTOR', ['i1']],
      ],
    );
  });

  it('leaves out the entity being viewed', () => {
    const grids = relationshipGrids(
      [
        { entityId: 'self', domainCode: 'FUND' },
        { entityId: 'other', domainCode: 'FUND' },
      ],
      [],
      'self',
    );
    assert.deepEqual(grids[0].entityIds, ['other']);
  });

  it('returns nothing when there are no related entities', () => {
    assert.deepEqual(relationshipGrids([], []), []);
  });

  it('keeps the same type on both sides, parent first', () => {
    const grids = relationshipGrids(
      [{ entityId: 'p', domainCode: 'FUND' }],
      [{ entityId: 'c', domainCode: 'FUND' }],
    );
    assert.deepEqual(grids.map((grid) => [grid.side, grid.entityIds[0]]), [
      ['parent', 'p'],
      ['child', 'c'],
    ]);
  });
});

describe('classifyRecordRelationships', () => {
  it('reads a security the way people do: its issuer is a parent and its position is a child', () => {
    // The `parents` arg is the stored parent_relationships (records that point at this
    // one); the `children` arg is the stored child_relationships (records it points at).
    const placed = classifyRecordRelationships(
      'SECURITY',
      [{ entityId: 'pos', domainCode: 'POSITION' }],
      [{ entityId: 'iss', domainCode: 'ISSUER' }],
    );
    assert.deepEqual(placed.parents.map((row) => row.entityId), ['iss']);
    assert.deepEqual(placed.children.map((row) => row.entityId), ['pos']);
  });

  it('reads a statement period: its issuer is a parent and its capital structure is a child', () => {
    const placed = classifyRecordRelationships(
      'STATEMENT_PERIOD',
      [{ entityId: 'cap', domainCode: 'CAPITAL_STRUCTURE' }],
      [{ entityId: 'iss', domainCode: 'ISSUER' }],
    );
    assert.deepEqual(placed.parents.map((row) => row.entityId), ['iss']);
    assert.deepEqual(placed.children.map((row) => row.entityId), ['cap']);
  });

  it('lists the records that point at an issuer as its children', () => {
    const placed = classifyRecordRelationships(
      'ISSUER',
      [
        { entityId: 'sec', domainCode: 'SECURITY' },
        { entityId: 'stmt', domainCode: 'STATEMENT_PERIOD' },
      ],
      [{ entityId: 'owner', domainCode: 'ISSUER' }],
    );
    assert.deepEqual(placed.parents.map((row) => row.entityId), ['owner']);
    assert.deepEqual(placed.children.map((row) => row.entityId), ['sec', 'stmt']);
  });

  it('keeps a one-to-many link on its stored side: a CLO fund owns its accounts, note classes and transaction', () => {
    // FUND_CLO_ACCOUNT and friends are stored fund -> account and marked ONE_TO_MANY;
    // POSITION_FUND is stored position -> fund and marked MANY_TO_ONE.
    const placed = classifyRecordRelationships(
      'FUND',
      [
        { entityId: 'pos', domainCode: 'POSITION', relationshipCode: 'POSITION_FUND', cardinality: 'MANY_TO_ONE' },
        { entityId: 'warehouse', domainCode: 'FUND', relationshipCode: 'CLO_WAREHOUSE_FUND', cardinality: 'ONE_TO_MANY' },
      ],
      [
        { entityId: 'acct', domainCode: 'CLO_ACCOUNT', relationshipCode: 'FUND_CLO_ACCOUNT', cardinality: 'ONE_TO_MANY' },
        { entityId: 'note', domainCode: 'CLO_NOTE_CLASS', relationshipCode: 'FUND_CLO_NOTE_CLASS', cardinality: 'one_to_many' },
        { entityId: 'txn', domainCode: 'CLO_TRANSACTION', relationshipCode: 'FUND_CLO_TRANSACTION', cardinality: 'ONE_TO_MANY' },
      ],
    );
    assert.deepEqual(placed.parents.map((row) => row.entityId), ['warehouse']);
    assert.deepEqual(placed.children.map((row) => row.entityId), ['pos', 'acct', 'note', 'txn']);
  });

  it('places a position\'s cash flows under it and its fund above it', () => {
    const placed = classifyRecordRelationships(
      'POSITION',
      [],
      [
        { entityId: 'fund', domainCode: 'FUND', relationshipCode: 'POSITION_FUND', cardinality: 'MANY_TO_ONE' },
        { entityId: 'cf', domainCode: 'CASH_FLOW', relationshipCode: 'POSITION_CASHFLOW', cardinality: 'ONE_TO_MANY' },
      ],
    );
    assert.deepEqual(placed.parents.map((row) => row.entityId), ['fund']);
    assert.deepEqual(placed.children.map((row) => row.entityId), ['cf']);
  });

  it('does not list a composite\'s other members on a record that references it', () => {
    const placed = classifyRecordRelationships(
      'SECURITY',
      [{ entityId: 'pos', domainCode: 'POSITION', members: [{ entityId: 'fund', domainCode: 'FUND' }] }],
      [],
    );
    assert.deepEqual(placed.children.map((row) => row.entityId), ['pos']);
    assert.deepEqual(placed.children[0].members, []);
  });
});

describe('singularRelatedRefs', () => {
  const relationships = [
    { relationshipCode: 'DEAL_ISSUER', parentDomainCode: 'DEAL', childDomainCode: 'ISSUER', cardinality: 'ONE_TO_ONE' },
    { relationshipCode: 'DEAL_SECURITY', parentDomainCode: 'DEAL', childDomainCode: 'SECURITY', cardinality: 'ONE_TO_MANY' },
    { relationshipCode: 'SECURITY_ISSUER', parentDomainCode: 'SECURITY', childDomainCode: 'ISSUER', cardinality: 'ONE_TO_ONE' },
  ];
  const counts = [
    { relationshipCode: 'DEAL_ISSUER', parentDomainCode: 'DEAL', childDomainCode: 'ISSUER', linkCount: 17, maxPerParent: 1, maxPerChild: 3 },
    { relationshipCode: 'DEAL_SECURITY', parentDomainCode: 'DEAL', childDomainCode: 'SECURITY', linkCount: 30, maxPerParent: 3, maxPerChild: 2 },
    { relationshipCode: 'SECURITY_ISSUER', parentDomainCode: 'ISSUER', childDomainCode: 'SECURITY', linkCount: 302, maxPerParent: 9, maxPerChild: 1 },
  ];

  it('keeps the one issuer on a deal and drops the securities', () => {
    const kept = singularRelatedRefs('DEAL', [
      { entityId: 'iss', domainCode: 'ISSUER', relationshipCode: 'DEAL_ISSUER' },
      { entityId: 'sec', domainCode: 'SECURITY', relationshipCode: 'DEAL_SECURITY' },
    ], relationships, counts);
    assert.deepEqual(kept.map((row) => row.entityId), ['iss']);
  });

  it('drops deals and securities from an issuer', () => {
    const kept = singularRelatedRefs('ISSUER', [
      { entityId: 'deal', domainCode: 'DEAL', relationshipCode: 'DEAL_ISSUER' },
      { entityId: 'sec', domainCode: 'SECURITY', relationshipCode: 'SECURITY_ISSUER' },
    ], relationships, counts);
    assert.deepEqual(kept, []);
  });
});

describe('orderRelationshipGrids', () => {
  it('sorts each side by the entity type name', () => {
    const ordered = orderRelationshipGrids(
      [
        { side: 'child', domainCode: 'SECURITY', entityIds: ['s'] },
        { side: 'parent', domainCode: 'ISSUER', entityIds: ['i'] },
        { side: 'parent', domainCode: 'FUND', entityIds: ['f'] },
        { side: 'child', domainCode: 'POSITION', entityIds: ['p'] },
      ],
      { FUND: 'Fund', ISSUER: 'Issuer', SECURITY: 'Security', POSITION: 'Position' },
    );
    assert.deepEqual(ordered.map((grid) => grid.domainCode), ['FUND', 'ISSUER', 'POSITION', 'SECURITY']);
  });
});
