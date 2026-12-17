import { describe, expect, it } from 'vitest';
import { changesFor, choosePolicy, guard, planDomain, readScope, type AbsenceCandidate, type AbsencePolicy } from './absence';

const AS_OF = '2026-11-30';

const positions: AbsencePolicy = {
  domainCode: 'POSITION',
  clientId: null,
  zeroAttributes: ['QUANTITY', 'MARKET_VALUE'],
  endAttributes: ['PRICE'],
  endLinks: [],
  status: null,
};

const collateral: AbsencePolicy = {
  domainCode: 'LEASE',
  clientId: 'c1',
  zeroAttributes: ['BALANCE'],
  endAttributes: [],
  endLinks: ['LEASE_DEAL'],
  status: null,
};

function candidate(entityId: string, partitionId: string, values: Partial<AbsenceCandidate['values'][number]>[] = [], links: AbsenceCandidate['links'] = []): AbsenceCandidate {
  return {
    entityId,
    code: entityId.toUpperCase(),
    name: entityId,
    partitionId,
    partitionCode: partitionId.toUpperCase(),
    values: values.map((value, index) => ({
      id: `${entityId}-v${index}`,
      attributeCode: 'QUANTITY',
      validFrom: '2026-10-31',
      validTo: '9999-12-31',
      value: '100',
      numeric: 100,
      ...value,
    })),
    links,
  };
}

describe('changesFor', () => {
  it('zeroes the listed amounts and ends the listed figures', () => {
    const changes = changesFor(candidate('p1', 'f1', [
      { attributeCode: 'QUANTITY' },
      { attributeCode: 'MARKET_VALUE', value: '250', numeric: 250 },
      { attributeCode: 'PRICE', value: '99.5', numeric: 99.5 },
      { attributeCode: 'COST_BASIS', value: '80', numeric: 80 },
    ]), positions, AS_OF, 'MAP');
    expect(changes.map((change) => `${change.kind}:${'attributeCode' in change ? change.attributeCode : ''}`)).toEqual(['ZERO:QUANTITY', 'ZERO:MARKET_VALUE', 'END:PRICE']);
  });

  it('changes nothing on a record already closed, so a second short file is quiet', () => {
    expect(changesFor(candidate('p1', 'f1', [
      { attributeCode: 'QUANTITY', value: '0', numeric: 0, validFrom: AS_OF },
      { attributeCode: 'MARKET_VALUE', value: '0', numeric: 0, validFrom: AS_OF },
    ]), positions, '2026-12-31', 'MAP')).toEqual([]);
  });

  it('does not end a figure that starts on the As Of date', () => {
    expect(changesFor(candidate('p1', 'f1', [{ attributeCode: 'PRICE', validFrom: AS_OF }]), positions, AS_OF, 'MAP')).toEqual([]);
  });

  it('leaves a record that holds nothing from this source', () => {
    expect(changesFor(candidate('p1', 'f1', []), positions, AS_OF, 'MAP')).toEqual([]);
  });

  it('ends the link to the facility and zeroes the balance of released collateral', () => {
    const changes = changesFor(
      candidate('l1', 'd1', [{ attributeCode: 'BALANCE', value: '5000', numeric: 5000 }], [{ id: 'k1', relationshipCode: 'LEASE_DEAL', validFrom: '2026-01-01', validTo: '9999-12-31', feedMap: null }]),
      collateral,
      AS_OF,
      'TAPE',
    );
    expect(changes).toEqual([
      expect.objectContaining({ kind: 'ZERO', attributeCode: 'BALANCE', from: '5000' }),
      { kind: 'END_LINK', relationshipCode: 'LEASE_DEAL', linkId: 'k1', validFrom: '2026-01-01' },
    ]);
  });

  it('closes a link this map wrote even when the record holds no value from the source', () => {
    const changes = changesFor(candidate('l1', 'd1', [], [{ id: 'k1', relationshipCode: 'LEASE_DEAL', validFrom: '2026-01-01', validTo: '9999-12-31', feedMap: 'TAPE' }]), collateral, AS_OF, 'TAPE');
    expect(changes).toHaveLength(1);
    expect(changesFor(candidate('l1', 'd1', [], [{ id: 'k1', relationshipCode: 'LEASE_DEAL', validFrom: '2026-01-01', validTo: '9999-12-31', feedMap: 'OTHER' }]), collateral, AS_OF, 'TAPE')).toEqual([]);
  });

  it('sets a dated status to closed alongside the other changes', () => {
    const changes = changesFor(candidate('p1', 'f1', [{ attributeCode: 'QUANTITY' }, { attributeCode: 'STATUS', value: 'Open', numeric: null }]), { ...positions, status: { attributeCode: 'STATUS', closedValue: 'Closed', openValue: 'Open' } }, AS_OF, 'MAP');
    expect(changes.at(-1)).toEqual(expect.objectContaining({ kind: 'STATUS', from: 'Open', to: 'Closed' }));
  });
});

describe('planDomain', () => {
  it('closes only records under partitions the file names, and never those it names', () => {
    const plan = planDomain({
      domainCode: 'POSITION',
      policy: positions,
      asOf: AS_OF,
      mapCode: 'MAP',
      candidates: [
        candidate('p1', 'credit', [{}]),
        candidate('p2', 'credit', [{}]),
        candidate('p3', 'credit', [{}]),
      ],
      named: new Set(['p1', 'p2']),
      partitions: new Map([['credit', 'CREDIT']]),
    });
    expect(plan.absent.map((record) => record.entityId)).toEqual(['p3']);
    expect(plan.partitions).toEqual([{ domainCode: 'POSITION', partitionId: 'credit', partitionCode: 'CREDIT', inScope: 3, named: 2, absent: 1 }]);
  });

  it('ignores records under a partition the file does not name: the real estate feed never closes credit funds', () => {
    const plan = planDomain({
      domainCode: 'POSITION',
      policy: positions,
      asOf: AS_OF,
      mapCode: 'MAP',
      candidates: [candidate('p1', 'credit', [{}]), candidate('r1', 'realestate', [{}])],
      named: new Set(['r1']),
      partitions: new Map([['realestate', 'RE FUND']]),
    });
    expect(plan.absent).toEqual([]);
  });
});

describe('guard', () => {
  const scope = { domains: [{ domainCode: 'POSITION', partitionDomain: 'FUND' }] };
  const count = (inScope: number, absent: number) => ({ domainCode: 'POSITION', partitionId: 'f', partitionCode: 'FUND A', inScope, named: inScope - absent, absent });

  it('lets a normal month through', () => {
    expect(guard({ scope, partitions: [count(40, 2)], rowCount: 38, previousRowCount: 40, previousPartitions: ['FUND A'], newerAsOf: null })).toEqual({ held: [], warnings: [] });
  });

  it('holds when too large a share of a partition would close', () => {
    expect(guard({ scope, partitions: [count(20, 5)], rowCount: 15, previousRowCount: null, previousPartitions: null, newerAsOf: null }).held[0]).toMatch(/5 of 20 records under FUND A would close, 25%/);
  });

  it('does not judge a share on a small partition', () => {
    expect(guard({ scope, partitions: [count(4, 2)], rowCount: 2, previousRowCount: null, previousPartitions: null, newerAsOf: null }).held).toEqual([]);
  });

  it('holds when too many records would close', () => {
    expect(guard({ scope: { ...scope, maxCount: 3 }, partitions: [count(400, 4)], rowCount: 396, previousRowCount: null, previousPartitions: null, newerAsOf: null }).held[0]).toMatch(/4 records under FUND A would close \(the limit is 3\)/);
  });

  it('holds a truncated file and an older file', () => {
    const held = guard({ scope, partitions: [count(40, 1)], rowCount: 20, previousRowCount: 40, previousPartitions: null, newerAsOf: '2026-12-31' }).held;
    expect(held).toHaveLength(2);
    expect(held[0]).toMatch(/as of 2026-12-31 is already loaded/);
    expect(held[1]).toMatch(/20 rows against 40.*50% fewer/);
  });

  it('warns when a partition from the last file is missing, and closes nothing under it', () => {
    const result = guard({ scope, partitions: [count(40, 0)], rowCount: 40, previousRowCount: 40, previousPartitions: ['FUND A', 'FUND B'], newerAsOf: null });
    expect(result.held).toEqual([]);
    expect(result.warnings[0]).toMatch(/FUND B was in the last file of this map and is not in this one/);
  });
});

describe('scope and policy', () => {
  it('reads only a usable scope', () => {
    expect(readScope(null)).toBeNull();
    expect(readScope({ domains: [] })).toBeNull();
    expect(readScope({ domains: [{ domainCode: 'position', partitionDomain: 'fund' }], maxShare: 5, maxCount: 10 })).toEqual({
      domains: [{ domainCode: 'POSITION', partitionDomain: 'FUND' }],
      maxShare: undefined,
      maxCount: 10,
      maxRowDrop: undefined,
    });
  });

  it("prefers the client's own policy for a type", () => {
    const shared = { ...positions };
    const own = { ...positions, clientId: 'c1', zeroAttributes: ['QUANTITY'] };
    expect(choosePolicy([shared, own], 'c1', 'POSITION')).toBe(own);
    expect(choosePolicy([shared, own], 'c2', 'POSITION')).toBe(shared);
  });
});
