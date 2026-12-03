import { describe, expect, it } from 'vitest';
import { EntityMatchIndex, codeUnavailableMessage, identifierCatalog, identifierFields, identifierParents, missingKeyParts, parentPart, type MatchEntity } from './entity-match';

const catalog = identifierCatalog([
  ['LEI'],
  ['ISSUER_LEGAL_NAME', 'LEI'],
  ['ISIN'],
  ['CUSIP'],
]);

function entity(partial: Partial<MatchEntity> & Pick<MatchEntity, 'id' | 'code' | 'name'>): MatchEntity {
  return {
    domainCode: 'ISSUER',
    clientId: 'client-1',
    active: true,
    provisional: false,
    identifiers: new Map(),
    ...partial,
  };
}

function indexWith(entities: MatchEntity[]): EntityMatchIndex {
  const index = new EntityMatchIndex(catalog, 'ISSUER', 'client-1');
  for (const item of entities) index.add(item);
  return index;
}

describe('entity match for loads', () => {
  it('matches a project name stored as another name of the borrower', () => {
    const index = indexWith([
      entity({ id: 'acme', code: 'ACME', name: 'Acme Holdings', aliases: ['Project Falcon'] }),
    ]);
    const hit = index.resolve({ code: 'Project Falcon', name: 'Project Falcon', attributes: new Map() });
    expect(hit).toMatchObject({ kind: 'match', via: 'name', entity: { id: 'acme' } });
  });

  it('matches a file that only has the issuer name to the entity with that name', () => {
    const index = indexWith([
      entity({ id: 'original', code: 'BENCH-ISS-0001', name: 'Bench Issuer 1' }),
      entity({ id: 'duplicate', code: 'Bench Issuer 1', name: 'Bench Issuer 1' }),
    ]);
    const hit = index.resolve({
      code: 'Bench Issuer 1',
      name: 'Bench Issuer 1',
      attributes: new Map(),
    });
    expect(hit.kind).toBe('match');
    if (hit.kind !== 'match') return;
    expect(hit.entity.id).toBe('original');
    expect(hit.via).toBe('name');
  });

  it('matches a shared identifier when the code and name differ', () => {
    const index = indexWith([
      entity({
        id: 'original',
        code: 'BENCH-ISS-0001',
        name: 'Northwind Packaging LLC',
        identifiers: new Map([['LEI', ['549300NORTHWIND00001']]]),
      }),
    ]);
    const hit = index.resolve({
      code: 'NW-FILE',
      name: 'Northwind Holdings',
      attributes: new Map([['LEI', '5493-00 NORTHWIND 00001']]),
    });
    expect(hit.kind).toBe('match');
    if (hit.kind !== 'match') return;
    expect(hit.entity.id).toBe('original');
    expect(hit.via).toBe('identifier');
  });

  it('matches the entity code, including punctuation differences', () => {
    const index = indexWith([
      entity({ id: 'original', code: 'BENCH-ISS-0001', name: 'Something else' }),
    ]);
    const hit = index.resolve({
      code: 'benchiss0001',
      name: 'Unrelated name',
      attributes: new Map(),
    });
    expect(hit.kind).toBe('match');
    if (hit.kind !== 'match') return;
    expect(hit.via).toBe('code');
    expect(hit.entity.id).toBe('original');
  });

  it('does not treat one part of a composite identifier as a match', () => {
    const index = indexWith([
      entity({
        id: 'original',
        code: 'ISS-1',
        name: 'Northwind Packaging',
        identifiers: new Map([
          ['ISSUER_LEGAL_NAME', ['Northwind Packaging LLC']],
          ['LEI', ['549300NORTHWIND00001']],
        ]),
      }),
    ]);
    const hit = index.resolve({
      code: 'OTHER',
      name: 'Different Issuer',
      attributes: new Map([['ISSUER_LEGAL_NAME', 'Northwind Packaging LLC']]),
    });
    expect(hit.kind).toBe('none');
  });

  it('matches a composite identifier when every part agrees', () => {
    const index = indexWith([
      entity({
        id: 'original',
        code: 'ISS-1',
        name: 'Stored name',
        identifiers: new Map([
          ['ISSUER_LEGAL_NAME', ['Northwind Packaging LLC']],
          ['LEI', ['549300NORTHWIND00001']],
        ]),
      }),
    ]);
    const hit = index.resolve({
      code: 'OTHER',
      name: 'Different Issuer',
      attributes: new Map([
        ['issuer_legal_name', 'Northwind Packaging, LLC'],
        ['lei', '549300NORTHWIND00001'],
      ]),
    });
    expect(hit.kind).toBe('match');
    if (hit.kind !== 'match') return;
    expect(hit.via).toBe('identifier');
  });

  it('ignores the same name and the same code on another client', () => {
    const index = indexWith([
      entity({ id: 'other', code: 'ISS-9', name: 'Bench Issuer 1', clientId: 'client-2' }),
    ]);
    expect(index.resolve({ code: 'NEW', name: 'Bench Issuer 1', attributes: new Map() }).kind).toBe('none');
    // Codes are unique within a client: this client may create its own ISS-9.
    expect(index.resolve({ code: 'ISS-9', name: 'Different', attributes: new Map() }).kind).toBe('none');
  });

  it('rejects a code that already belongs to another domain', () => {
    const index = indexWith([
      entity({ id: 'fund', code: 'SHARED', name: 'Shared', domainCode: 'FUND' }),
    ]);
    const hit = index.resolve({ code: 'SHARED', name: 'Shared', attributes: new Map() });
    expect(hit.kind).toBe('rejected');
    if (hit.kind !== 'rejected') return;
    expect(hit.message).toContain('FUND');
  });

  it('refuses to guess when two coded entities share a name', () => {
    const index = indexWith([
      entity({ id: 'a', code: 'ISS-A', name: 'Northwind' }),
      entity({ id: 'b', code: 'ISS-B', name: 'Northwind' }),
    ]);
    const hit = index.resolve({ code: 'FILE', name: 'Northwind', attributes: new Map() });
    expect(hit.kind).toBe('ambiguous');
    if (hit.kind !== 'ambiguous') return;
    expect(hit.entities.map((item) => item.id).sort()).toEqual(['a', 'b']);
  });

  it('collapses a later file row onto an entity resolved earlier in the same load', () => {
    const index = new EntityMatchIndex(catalog, 'ISSUER', 'client-1');
    const first = {
      code: 'FILE-1',
      name: 'Cedar Ridge',
      attributes: new Map([['LEI', '549300CEDAR000000001']]),
    };
    expect(index.resolve(first).kind).toBe('none');
    index.add(entity({
      id: 'pending:FILE-1',
      code: first.code,
      name: first.name,
      provisional: true,
      identifiers: new Map([['LEI', ['549300CEDAR000000001']]]),
    }));
    const second = index.resolve({
      code: 'FILE-2',
      name: 'Cedar Ridge Holdings',
      attributes: new Map([['LEI', '549300CEDAR000000001']]),
    });
    expect(second.kind).toBe('match');
    if (second.kind !== 'match') return;
    expect(second.entity.id).toBe('pending:FILE-1');
    expect(second.via).toBe('identifier');
  });

  it('matches a reused identifier to the entity that held it on the file as-of date', () => {
    const loanCatalog = identifierCatalog([['LOAN_X_CODE']]);
    const index = new EntityMatchIndex(loanCatalog, 'SECURITY', 'client-1');
    index.add(entity({
      id: 'prior',
      code: 'LOAN-001',
      name: 'Original term loan',
      domainCode: 'SECURITY',
      identifierTerms: new Map([['LOAN_X_CODE', [{ value: 'LX123456', validFrom: '2020-01-01', validTo: '2024-06-30' }]]]),
    }));
    index.add(entity({
      id: 'successor',
      code: 'LX123456',
      name: 'Refinanced term loan',
      domainCode: 'SECURITY',
      identifierTerms: new Map([['LOAN_X_CODE', [{ value: 'LX-123456', validFrom: '2024-07-01', validTo: '9999-12-31' }]]]),
    }));

    const historical = index.resolve({
      code: 'LX123456',
      name: 'Refinanced term loan',
      attributes: new Map([['Loan_X_Code', 'LX-123456']]),
    }, '2024-03-31');
    expect(historical.kind).toBe('match');
    if (historical.kind !== 'match') return;
    expect(historical.entity.id).toBe('prior');
    expect(historical.via).toBe('identifier');

    const current = index.resolve({
      code: 'LX123456',
      name: 'Original term loan',
      attributes: new Map([['LOAN_X_CODE', 'LX123456']]),
    }, '2024-09-30');
    expect(current.kind).toBe('match');
    if (current.kind !== 'match') return;
    expect(current.entity.id).toBe('successor');

    const gap = index.resolve({
      code: 'FILE-ONLY',
      name: 'Unrelated',
      attributes: new Map([['LOAN_X_CODE', 'LX123456']]),
    }, '2019-12-31');
    expect(gap.kind).toBe('none');
  });

  it('asks for a decision when two entities hold the identifier on the as-of date', () => {
    const loanCatalog = identifierCatalog([['LOAN_X_CODE']]);
    const index = new EntityMatchIndex(loanCatalog, 'SECURITY', 'client-1');
    index.add(entity({
      id: 'a',
      code: 'LOAN-001',
      name: 'First loan',
      domainCode: 'SECURITY',
      identifierTerms: new Map([['LOAN_X_CODE', [{ value: 'LX1', validFrom: '2020-01-01', validTo: '9999-12-31' }]]]),
    }));
    index.add(entity({
      id: 'b',
      code: 'LOAN-002',
      name: 'Second loan',
      domainCode: 'SECURITY',
      identifierTerms: new Map([['LOAN_X_CODE', [{ value: 'LX1', validFrom: '2020-01-01', validTo: '9999-12-31' }]]]),
    }));
    const hit = index.resolve({
      code: 'FILE',
      name: 'Incoming',
      attributes: new Map([['LOAN_X_CODE', 'LX1']]),
    }, '2024-03-31');
    expect(hit.kind).toBe('ambiguous');
    if (hit.kind !== 'ambiguous') return;
    expect(hit.via).toBe('identifier');
    expect(hit.entities.map((item) => item.id).sort()).toEqual(['a', 'b']);
  });

  it('strips a legal suffix when comparing names', () => {
    const index = indexWith([
      entity({ id: 'original', code: 'DQ-ISS-NORTHWIND', name: 'Northwind Packaging' }),
    ]);
    const hit = index.resolve({
      code: 'Northwind Packaging LLC',
      name: 'Northwind Packaging LLC',
      attributes: new Map(),
    });
    expect(hit.kind).toBe('match');
    if (hit.kind !== 'match') return;
    expect(hit.entity.id).toBe('original');
    expect(hit.via).toBe('name');
  });
});

describe('entity match keeps each client to its own records', () => {
  const base = { domainCode: 'ISSUER', active: true, provisional: false, identifiers: new Map<string, string[]>() };

  it('matches only the own record when another client holds a code that reads the same', () => {
    // Client A owns ACME1. Client B owns ACME-1. The file code compacts to both and equals neither.
    const index = new EntityMatchIndex(identifierCatalog([['LEI']]), 'ISSUER', 'client-A');
    index.add({ ...base, id: 'A-entity', code: 'ACME1', name: 'Acme A', clientId: 'client-A' });
    index.add({ ...base, id: 'B-entity', code: 'ACME-1', name: 'Acme Victim Holdings', clientId: 'client-B' });
    const hit = index.resolve({ code: 'acme_1', name: 'x', attributes: new Map() });
    expect(hit).toMatchObject({ kind: 'match', via: 'code', entity: { id: 'A-entity' } });
    expect(JSON.stringify(hit)).not.toContain('B-entity');
    expect(JSON.stringify(hit)).not.toContain('Victim');
  });

  it('never offers another client\'s record as a choice', () => {
    const index = new EntityMatchIndex(identifierCatalog([['LEI']]), 'ISSUER', 'client-A');
    index.add({ ...base, id: 'A1', code: 'ACME1', name: 'Acme', clientId: 'client-A' });
    index.add({ ...base, id: 'A2', code: 'ACME_1', name: 'Acme', clientId: 'client-A' });
    index.add({ ...base, id: 'B1', code: 'ACME-1', name: 'Acme', clientId: 'client-B' });
    const hit = index.resolve({ code: 'Acme 1', name: 'Acme', attributes: new Map() });
    expect(hit.kind).toBe('ambiguous');
    if (hit.kind !== 'ambiguous') return;
    expect(hit.entities.map((item) => item.id).sort()).toEqual(['A1', 'A2']);
    expect(hit.message).not.toContain('ACME-1');
  });

  it('does not match on an identifier another client holds', () => {
    const index = new EntityMatchIndex(identifierCatalog([['LEI']]), 'ISSUER', 'client-A');
    index.add({ ...base, id: 'B1', code: 'B-ISSUER', name: 'Secret Borrower', clientId: 'client-B', identifiers: new Map([['LEI', ['549300SECRET0000001']]]) });
    const hit = index.resolve({ code: 'NEW-ISSUER', name: 'New', attributes: new Map([['LEI', '549300SECRET0000001']]) });
    expect(hit.kind).toBe('none');
  });

  it('lets a new record take a code another client holds, and says nothing of it', () => {
    const index = new EntityMatchIndex(identifierCatalog([['LEI']]), 'ISSUER', 'client-A');
    index.add({ ...base, id: 'B-entity', code: 'SECRET-DEAL', name: 'Project X', clientId: 'client-B' });
    const hit = index.resolve({ code: 'SECRET-DEAL', name: 'x', attributes: new Map() });
    expect(hit).toEqual({ kind: 'none' });
  });

  it('refuses a code reserved by the database, unless the row is one of the client\'s own records', () => {
    const index = new EntityMatchIndex(identifierCatalog([['LEI']]), 'ISSUER', 'client-A');
    index.reserveCode('TAKEN');
    index.add({ ...base, id: 'A1', code: 'A-OWN', name: 'Own Name', clientId: 'client-A' });
    expect(index.resolve({ code: 'TAKEN', name: 'Something else', attributes: new Map() })).toEqual({ kind: 'rejected', message: codeUnavailableMessage('TAKEN') });
    // The row matches a record of this client by name, so no new record takes the code.
    expect(index.resolve({ code: 'TAKEN', name: 'Own Name', attributes: new Map() })).toMatchObject({ kind: 'match', entity: { id: 'A1' } });
  });
});

describe('a key with a parent: the statement period', () => {
  const key = ['STATEMENT_END', 'STATEMENT_PERIOD_TYPE', 'STATEMENT_BASIS', parentPart('ISSUER')];
  const statements = identifierCatalog([key], [key]);
  const term = (value: string) => [{ value, validFrom: '2020-01-01', validTo: '9999-12-31' }];
  const stored = (id: string, code: string, issuer: string, end: string, type: string, basis: string): MatchEntity => ({
    id, code, name: code, domainCode: 'STATEMENT_PERIOD', clientId: 'client-1', active: true, provisional: false,
    identifiers: new Map(),
    identifierTerms: new Map([
      ['STATEMENT_END', term(end)], ['STATEMENT_PERIOD_TYPE', term(type)], ['STATEMENT_BASIS', term(basis)], [parentPart('ISSUER'), term(issuer)],
    ]),
  });
  const row = (code: string, issuer: string, end: string, type: string, basis: string, name = code) => ({
    code, name,
    attributes: new Map([['STATEMENT_END', end], ['STATEMENT_PERIOD_TYPE', type], ['STATEMENT_BASIS', basis]]),
    parents: new Map([['ISSUER', issuer]]),
  });
  const index = () => {
    const built = new EntityMatchIndex(statements, 'STATEMENT_PERIOD', 'client-1');
    built.add(stored('q3', 'BW-STMT-202609', 'BRIGHTWATER', '2026-09-30', 'QUARTER', 'ACTUAL'));
    built.add(stored('q3-fc', 'BW-STMT-202609-FORECAST', 'BRIGHTWATER', '2026-09-30', 'QUARTER', 'FORECAST'));
    built.add(stored('cq3', 'CM-STMT-202609', 'CORMORANT', '2026-09-30', 'QUARTER', 'ACTUAL'));
    return built;
  };

  it('keeps the parent out of the fields and names it as a parent', () => {
    expect(identifierFields(statements)).toEqual(['STATEMENT_END', 'STATEMENT_PERIOD_TYPE', 'STATEMENT_BASIS']);
    expect(identifierParents(statements)).toEqual(['ISSUER']);
    // A parent alone identifies nothing.
    expect(identifierCatalog([[parentPart('ISSUER')]]).singles).toEqual([]);
  });

  it('loads a quarter onto the statement with the same issuer, end, type and basis, whatever code the file gives', () => {
    expect(index().resolve(row('NEW-CODE', 'BRIGHTWATER', '2026-09-30', 'QUARTER', 'ACTUAL'), '2026-09-30')).toMatchObject({ kind: 'match', via: 'identifier', entity: { id: 'q3' } });
    expect(index().resolve(row('NEW-CODE', 'BRIGHTWATER', '2026-09-30', 'QUARTER', 'FORECAST'), '2026-09-30')).toMatchObject({ kind: 'match', entity: { id: 'q3-fc' } });
    expect(index().resolve(row('NEW-CODE', 'CORMORANT', '2026-09-30', 'QUARTER', 'ACTUAL'), '2026-09-30')).toMatchObject({ kind: 'match', entity: { id: 'cq3' } });
  });

  it('makes a new statement when any part differs, even when the name is the same', () => {
    // The same quarter end, as twelve months: a statement of its own, though its name matches the quarter's.
    expect(index().resolve(row('BW-LTM', 'BRIGHTWATER', '2026-09-30', 'LTM', 'ACTUAL', 'BW-STMT-202609'), '2026-09-30')).toEqual({ kind: 'none' });
    expect(index().resolve(row('BW-Q4', 'BRIGHTWATER', '2026-12-31', 'QUARTER', 'ACTUAL'), '2026-12-31')).toEqual({ kind: 'none' });
  });

  it('matches a statement made earlier in the same load by its key', () => {
    const built = index();
    built.add({ id: 'pending:A', code: 'A', name: 'A', domainCode: 'STATEMENT_PERIOD', clientId: 'client-1', active: true, provisional: true,
      identifiers: new Map([['STATEMENT_END', ['2027-03-31']], ['STATEMENT_PERIOD_TYPE', ['QUARTER']], ['STATEMENT_BASIS', ['ACTUAL']], [parentPart('ISSUER'), ['BRIGHTWATER']]]) });
    expect(built.resolve(row('B', 'BRIGHTWATER', '2027-03-31', 'QUARTER', 'ACTUAL'), '2027-03-31')).toMatchObject({ kind: 'match', entity: { id: 'pending:A' } });
  });

  it('says which parts of a required key a row leaves blank', () => {
    expect(missingKeyParts(statements, row('X', 'BRIGHTWATER', '2026-09-30', 'QUARTER', 'ACTUAL'))).toEqual([]);
    expect(missingKeyParts(statements, { code: 'X', name: 'X', attributes: new Map([['STATEMENT_END', '2026-09-30']]) }))
      .toEqual(['STATEMENT_PERIOD_TYPE', 'STATEMENT_BASIS', parentPart('ISSUER')]);
    expect(missingKeyParts(catalog, { code: 'X', name: 'X', attributes: new Map() })).toEqual([]);
  });
});
