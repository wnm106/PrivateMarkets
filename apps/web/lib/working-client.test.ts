import { describe, expect, it } from 'vitest';
import { signInMarker, switchableClients, workingClient } from './working-client';

const A = { id: 'a', clientName: 'Alpha' };
const B = { id: 'b', clientName: 'Beta' };

function token(payload: Record<string, unknown>): string {
  const body = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `header.${body}.signature`;
}

describe('workingClient', () => {
  it('shows the one client a member belongs to', () => {
    expect(workingClient({ clients: [A], impersonating: null })).toEqual({ label: 'Alpha', clientId: 'a', supportMode: false });
  });

  it('shows the client being viewed in support mode, not the staff member\'s own', () => {
    expect(workingClient({ clients: [A], impersonating: { clientId: 'b', clientName: 'Beta' } })).toEqual({
      label: 'Beta',
      clientId: 'b',
      supportMode: true,
    });
  });

  it('names every client when a member is in several, and scopes to none', () => {
    expect(workingClient({ clients: [A, B], impersonating: null })).toEqual({ label: 'Alpha, Beta', clientId: null, supportMode: false });
  });

  it('says so when there is no client', () => {
    expect(workingClient({ clients: [], impersonating: null })).toEqual({ label: 'No client', clientId: null, supportMode: false });
  });
});

describe('switchableClients', () => {
  it('lists active clients by name', () => {
    expect(switchableClients([{ ...B, isActive: true }, { id: 'c', clientName: 'Closed', isActive: false }, A]).map((c) => c.id)).toEqual(['a', 'b']);
  });
});

describe('signInMarker', () => {
  it('is the session and its assurance level', () => {
    expect(signInMarker(token({ session_id: 's1', aal: 'aal2' }))).toBe('s1:aal2');
  });

  it('changes when the second factor is passed', () => {
    expect(signInMarker(token({ session_id: 's1', aal: 'aal1' }))).not.toBe(signInMarker(token({ session_id: 's1', aal: 'aal2' })));
  });

  it('is nothing without a session id or a readable token', () => {
    expect(signInMarker(token({ aal: 'aal2' }))).toBeNull();
    expect(signInMarker('not-a-token')).toBeNull();
    expect(signInMarker(null)).toBeNull();
  });
});
