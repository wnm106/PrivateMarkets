import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { switchableClients, workingClient } from './working-client';

const A = { clientId: 'a', clientName: 'Alpha', isCurrent: false };
const B = { clientId: 'b', clientName: 'Beta', isCurrent: false };

describe('workingClient', () => {
  it('shows the client this sign-in entered', () => {
    assert.deepEqual(
      workingClient({ memberships: [A, { ...B, isCurrent: true }], workingClient: { clientId: 'b', clientName: 'Beta' } }),
      { label: 'Beta', clientId: 'b' },
    );
  });

  it('never stands in for a client the sign-in has not entered', () => {
    assert.deepEqual(workingClient({ memberships: [A], workingClient: null }), { label: 'No client chosen', clientId: null });
    assert.deepEqual(workingClient({ memberships: [A, B], workingClient: null }), { label: 'No client chosen', clientId: null });
  });
});

describe('switchableClients', () => {
  it('lists the person\'s own clients by name', () => {
    assert.deepEqual(switchableClients([B, A]).map((c) => c.id), ['a', 'b']);
  });
});
