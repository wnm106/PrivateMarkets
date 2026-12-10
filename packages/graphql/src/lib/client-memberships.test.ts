import { describe, expect, it } from 'vitest';
import { membershipFields } from './client-memberships';

describe('membershipFields', () => {
  it('lists every client the person has an account in and names the current one', () => {
    const result = membershipFields([
      { client_id: 'a', client_code: 'A', client_name: 'Alpha', is_current: false, last_entered_at: null },
      { client_id: 'b', client_code: 'B', client_name: 'Bravo', is_current: true, last_entered_at: '2026-12-10T00:00:00Z' },
    ]);
    expect(result.memberships.map((m) => m.clientId)).toEqual(['a', 'b']);
    expect(result.workingClient).toEqual({ clientId: 'b', clientCode: 'B', clientName: 'Bravo' });
  });

  it('has no working client before the sign-in enters one', () => {
    const result = membershipFields([
      { client_id: 'a', client_code: 'A', client_name: 'Alpha', is_current: false, last_entered_at: null },
    ]);
    expect(result.workingClient).toBeNull();
  });

  it('copes with no rows', () => {
    expect(membershipFields(null)).toEqual({ memberships: [], workingClient: null });
  });
});
