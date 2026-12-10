import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { clientsToChoose, signInMarker, switchableClients, workingClient } from './working-client';

const A = { clientId: 'a', clientName: 'Alpha', isCurrent: false };
const B = { clientId: 'b', clientName: 'Beta', isCurrent: false };

function token(payload: Record<string, unknown>): string {
  const body = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `header.${body}.signature`;
}

describe('workingClient', () => {
  it('shows the one client a member has an account in', () => {
    assert.deepEqual(workingClient({ memberships: [A], workingClient: null }), { label: 'Alpha', clientId: 'a' });
  });

  it('shows the client this sign-in entered', () => {
    assert.deepEqual(
      workingClient({ memberships: [A, { ...B, isCurrent: true }], workingClient: { clientId: 'b', clientName: 'Beta' } }),
      { label: 'Beta', clientId: 'b' },
    );
  });

  it('names every client when a member is in several and has entered none', () => {
    assert.deepEqual(workingClient({ memberships: [A, B], workingClient: null }), { label: 'Alpha, Beta', clientId: null });
  });

  it('says so when there is no client', () => {
    assert.deepEqual(workingClient({ memberships: [], workingClient: null }), { label: 'No client', clientId: null });
  });
});

describe('switchableClients', () => {
  it('lists the person\'s own clients by name', () => {
    assert.deepEqual(switchableClients([B, A]).map((c) => c.id), ['a', 'b']);
  });
});

describe('signInMarker', () => {
  it('is the session and its assurance level', () => {
    assert.equal(signInMarker(token({ session_id: 's1', aal: 'aal2' })), 's1:aal2');
  });

  it('changes when the second factor is passed', () => {
    assert.notEqual(signInMarker(token({ session_id: 's1', aal: 'aal1' })), signInMarker(token({ session_id: 's1', aal: 'aal2' })));
  });

  it('is nothing without a session id or a readable token', () => {
    assert.equal(signInMarker(token({ aal: 'aal2' })), null);
    assert.equal(signInMarker('not-a-token'), null);
    assert.equal(signInMarker(null), null);
  });
});

describe('clientsToChoose', () => {
  it('asks a person with two accounts to choose, by name', () => {
    assert.deepEqual(clientsToChoose({ memberships: [B, A], workingClient: null }), [
      { id: 'a', clientName: 'Alpha' },
      { id: 'b', clientName: 'Beta' },
    ]);
  });

  it('asks nothing of a person with one account', () => {
    assert.deepEqual(clientsToChoose({ memberships: [A], workingClient: null }), []);
  });

  it('asks nothing once the sign-in has entered a client', () => {
    assert.deepEqual(clientsToChoose({ memberships: [{ ...A, isCurrent: true }, B], workingClient: { clientId: 'a', clientName: 'Alpha' } }), []);
  });
});
