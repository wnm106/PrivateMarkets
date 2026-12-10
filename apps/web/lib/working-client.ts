/**
 * The client a signed-in person is working in, for the account block, and the
 * mark that says a sign-in has already been sent back to its last client.
 */

export interface ClientRef {
  id: string;
  clientName: string;
  isActive?: boolean | null;
}

/** A client the person has their own account in (Me.memberships). */
export interface Membership {
  clientId: string;
  clientName: string;
  isCurrent: boolean;
}

export interface WorkingClientInput {
  memberships: Membership[];
  workingClient: { clientId: string; clientName: string } | null;
}

export interface WorkingClient {
  /** What the account block shows. */
  label: string;
  /** The one client the session is scoped to, when there is exactly one. */
  clientId: string | null;
}

/**
 * The client this sign-in entered (tenancy.session_clients) scopes it to that
 * client alone. Before it enters one, a person with one account works in that
 * client, and a person with several sees them all at once.
 */
export function workingClient(me: WorkingClientInput): WorkingClient {
  if (me.workingClient) return { label: me.workingClient.clientName, clientId: me.workingClient.clientId };
  if (me.memberships.length === 0) return { label: 'No client', clientId: null };
  if (me.memberships.length === 1) return { label: me.memberships[0].clientName, clientId: me.memberships[0].clientId };
  return { label: me.memberships.map((client) => client.clientName).join(', '), clientId: null };
}

/**
 * The clients a person must choose between before the app can work in one, or
 * an empty list when it already can. A person with accounts in two clients who
 * has entered neither sees both at once: screens made for one client, the
 * record switch and the assistant's follows and brief are then off
 * (tenancy.surface_caller and ops.assistant_client each need a single client).
 */
export function clientsToChoose(me: WorkingClientInput): ClientRef[] {
  if (me.workingClient) return [];
  const open = switchableClients(me.memberships);
  return open.length > 1 ? open : [];
}

/** The clients a person can enter: their own accounts, by name. */
export function switchableClients(memberships: Membership[]): ClientRef[] {
  return memberships
    .map((membership) => ({ id: membership.clientId, clientName: membership.clientName }))
    .sort((a, b) => a.clientName.localeCompare(b.clientName));
}

/**
 * One value per sign-in and assurance level, read from the access token. A
 * token refresh keeps both, so the mark holds for the whole sign-in. It changes
 * when the second factor is passed, because staff powers start only then.
 */
export function signInMarker(accessToken: string | null | undefined): string | null {
  const segment = accessToken?.split('.')[1];
  if (!segment) return null;
  try {
    const payload = JSON.parse(atob(segment.replace(/-/g, '+').replace(/_/g, '/'))) as {
      session_id?: unknown;
      aal?: unknown;
    };
    if (typeof payload.session_id !== 'string' || !payload.session_id) return null;
    return `${payload.session_id}:${typeof payload.aal === 'string' ? payload.aal : 'aal1'}`;
  } catch {
    return null;
  }
}
