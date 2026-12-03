import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { clientsToChoose, signInMarker, switchableClients, workingClient } from './working-client';

const A = { id: 'a', clientName: 'Alpha' };
const B = { id: 'b', clientName: 'Beta' };

function token(payload: Record<string, unknown>): string {
  const body = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `header.${body}.signature`;
}

describe('workingClient', () => {
  it('shows the one client a member belongs to', () => {
    assert.deepEqual(workingClient({ clients: [A], impersonating: null }), { label: 'Alpha', clientId: 'a', supportMode: false });
  });

  it('shows the client being viewed in support mode, not the staff member\'s own', () => {
    assert.deepEqual(workingClient({ clients: [A], impersonating: { clientId: 'b', clientName: 'Beta' } }), {
      label: 'Beta',
      clientId: 'b',
      supportMode: true,
    });
  });

  it('names every client when a member is in several, and scopes to none', () => {
    assert.deepEqual(workingClient({ clients: [A, B], impersonating: null }), { label: 'Alpha, Beta', clientId: null, supportMode: false });
  });

  it('says so when there is no client', () => {
    assert.deepEqual(workingClient({ clients: [], impersonating: null }), { label: 'No client', clientId: null, supportMode: false });
  });
});

describe('switchableClients', () => {
  it('lists active clients by name', () => {
    assert.deepEqual(
      switchableClients([{ ...B, isActive: true }, { id: 'c', clientName: 'Closed', isActive: false }, A]).map((c) => c.id),
      ['a', 'b'],
    );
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
  it('asks a person in two clients to choose, by name', () => {
    assert.deepEqual(clientsToChoose({ clients: [B, A], impersonating: null }), [A, B]);
  });

  it('asks nothing of a person in one client', () => {
    assert.deepEqual(clientsToChoose({ clients: [A], impersonating: null }), []);
  });

  it('asks nothing while support mode holds the session to one client', () => {
    assert.deepEqual(clientsToChoose({ clients: [A, B], impersonating: { clientId: 'a', clientName: 'Alpha' } }), []);
  });

  it('leaves out an inactive client, so one open client needs no choice', () => {
    assert.deepEqual(clientsToChoose({ clients: [A, { ...B, isActive: false }], impersonating: null }), []);
  });
});
