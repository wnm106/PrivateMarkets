/**
 * Which client a person returns to when they sign in.
 *
 * Platform staff work in a client through support mode, and a support session
 * runs out on its own after eight hours (tenancy.active_impersonation_client_id).
 * A session that ran out was never left by choice, so the next sign-in goes
 * back to that client. A session the person ended themselves is not resumed:
 * they chose to leave it.
 */
export interface SupportSessionRow {
  client_id: string;
  started_at: string;
  ended_at: string | null;
  expires_at: string;
}

export function clientToResume(sessions: SupportSessionRow[], now: Date): string | null {
  const latest = [...sessions].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0];
  if (!latest) return null;
  // Ended by hand, or by starting another session: not where they last were.
  if (latest.ended_at) return null;
  // Still running: they are already in that client.
  if (Date.parse(latest.expires_at) > now.getTime()) return null;
  return latest.client_id;
}
