import { describe, expect, it } from 'vitest';
import { clientToResume, type SupportSessionRow } from './resume-client';

const NOW = new Date('2026-11-26T18:00:00Z');

function session(over: Partial<SupportSessionRow>): SupportSessionRow {
  return {
    client_id: 'client-a',
    started_at: '2026-11-25T08:00:00Z',
    ended_at: null,
    expires_at: '2026-11-25T16:00:00Z',
    ...over,
  };
}

describe('clientToResume', () => {
  it('returns nothing for a person who never used support mode', () => {
    expect(clientToResume([], NOW)).toBeNull();
  });

  it('returns the client of a session that ran out on its own', () => {
    expect(clientToResume([session({})], NOW)).toBe('client-a');
  });

  it('does not resume a session the person ended themselves', () => {
    expect(clientToResume([session({ ended_at: '2026-11-25T12:00:00Z' })], NOW)).toBeNull();
  });

  it('does not restart a session that is still running', () => {
    expect(clientToResume([session({ started_at: '2026-11-26T12:00:00Z', expires_at: '2026-11-26T20:00:00Z' })], NOW)).toBeNull();
  });

  it('goes by the most recent session, whatever order the rows arrive in', () => {
    const older = session({ client_id: 'client-a', started_at: '2026-11-24T08:00:00Z', expires_at: '2026-11-24T16:00:00Z' });
    const newer = session({ client_id: 'client-b', started_at: '2026-11-25T08:00:00Z', expires_at: '2026-11-25T16:00:00Z' });
    expect(clientToResume([older, newer], NOW)).toBe('client-b');
    expect(clientToResume([newer, older], NOW)).toBe('client-b');
  });

  it('does not fall back to an older client when the latest session was ended', () => {
    const older = session({ client_id: 'client-a', started_at: '2026-11-24T08:00:00Z', expires_at: '2026-11-24T16:00:00Z' });
    const newer = session({ client_id: 'client-b', started_at: '2026-11-25T08:00:00Z', ended_at: '2026-11-25T09:00:00Z' });
    expect(clientToResume([older, newer], NOW)).toBeNull();
  });
});
