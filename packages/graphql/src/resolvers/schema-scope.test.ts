import { describe, expect, it } from 'vitest';
import { inheritEntityClientId, schemaRowWriteRefusal, type EntityClientCaller } from './schema-scope';

const client = 'client-1';
const other = 'client-2';

function caller(partial: Partial<EntityClientCaller> = {}): EntityClientCaller {
  return {
    isTenantAdmin: false,
    impersonatingId: null,
    memberIds: [client],
    ...partial,
  };
}

describe('entity client inheritance', () => {
  it('uses the simulated client when no client is requested', () => {
    expect(inheritEntityClientId(caller({ isTenantAdmin: true, impersonatingId: other, memberIds: [] }))).toBe(other);
  });

  it('keeps a simulated session on that client even if another id is sent', () => {
    expect(() => inheritEntityClientId(caller({ impersonatingId: other }), client)).toThrow(/that client/);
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

  it('tells a tenant admin in support mode to leave it before changing a shared field', () => {
    const message = schemaRowWriteRefusal({ isTenantAdmin: true, impersonatingId: other }, shared, 'Acme');
    expect(message).toMatch(/Price is a shared field/);
    expect(message).toMatch(/support mode for Acme/);
    expect(message).toMatch(/Leave support mode/);
  });

  it('tells anyone else a shared field is for a tenant admin', () => {
    expect(schemaRowWriteRefusal({ isTenantAdmin: false, impersonatingId: null }, shared)).toMatch(/Only a tapestr.ai tenant admin/);
  });

  it('names the owning client of a client field', () => {
    expect(schemaRowWriteRefusal(null, { name: 'Strategy', clientId: client, clientName: 'Acme' })).toMatch(/belongs to Acme/);
  });

  it('says so when the field cannot be found', () => {
    expect(schemaRowWriteRefusal(null, null)).toMatch(/no longer exists/);
  });
});
