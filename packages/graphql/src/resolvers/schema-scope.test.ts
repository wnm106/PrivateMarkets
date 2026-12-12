import { describe, expect, it } from 'vitest';
import { inheritEntityClientId, schemaRowWriteRefusal, type EntityClientCaller } from './schema-scope';

const client = 'client-1';
const other = 'client-2';

function caller(partial: Partial<EntityClientCaller> = {}): EntityClientCaller {
  return {
    isTenantAdmin: false,
    workingClientId: null,
    memberIds: [client],
    ...partial,
  };
}

describe('entity client inheritance', () => {
  it('uses the client the sign-in entered when no client is requested', () => {
    expect(inheritEntityClientId(caller({ workingClientId: other, memberIds: [client, other] }))).toBe(other);
  });

  it('keeps new records in the entered client even if another id is sent', () => {
    expect(() => inheritEntityClientId(caller({ workingClientId: other, memberIds: [client, other] }), client)).toThrow(/client you are working in/);
  });

  it('uses the only membership when the editor does not ask', () => {
    expect(inheritEntityClientId(caller())).toBe(client);
    expect(inheritEntityClientId(caller({ isTenantAdmin: true }))).toBe(client);
  });

  it('refuses to guess when the caller works in more than one client', () => {
    expect(() => inheritEntityClientId(caller({ memberIds: [client, other] }))).toThrow(/Open the client/);
  });
});

describe('why a schema write changed nothing', () => {
  const shared = { name: 'Price', clientId: null };

  it('says a shared field is for a tenant admin', () => {
    expect(schemaRowWriteRefusal(shared)).toMatch(/Only a tapestr.ai tenant admin/);
  });

  it('names the owning client of a client field', () => {
    expect(schemaRowWriteRefusal({ name: 'Strategy', clientId: client, clientName: 'Acme' })).toMatch(/belongs to Acme/);
  });

  it('says so when the field cannot be found', () => {
    expect(schemaRowWriteRefusal(null)).toMatch(/no longer exists/);
  });
});
