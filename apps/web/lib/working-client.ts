/**
 * The client a signed-in person is working in, for the account block, and the
 * mark that says a sign-in has already been sent back to its last client.
 */

export interface ClientRef {
  id: string;
  clientName: string;
  isActive?: boolean | null;
}

export interface WorkingClientInput {
  clients: ClientRef[];
  impersonating: { clientId: string; clientName: string | null } | null;
}

export interface WorkingClient {
  /** What the account block shows. */
  label: string;
  /** The one client the session is scoped to, when there is exactly one. */
  clientId: string | null;
  /** True when platform staff are viewing as this client. */
  supportMode: boolean;
}

/**
 * Support mode scopes the session to that client alone
 * (tenancy.current_client_ids), so it wins over the person's own memberships.
 */
export function workingClient(me: WorkingClientInput): WorkingClient {
  if (me.impersonating) {
    return {
      label: me.impersonating.clientName || 'Client',
      clientId: me.impersonating.clientId,
      supportMode: true,
    };
  }
  if (me.clients.length === 0) return { label: 'No client', clientId: null, supportMode: false };
  if (me.clients.length === 1) {
    return { label: me.clients[0].clientName, clientId: me.clients[0].id, supportMode: false };
  }
  return { label: me.clients.map((client) => client.clientName).join(', '), clientId: null, supportMode: false };
}

/**
 * The clients a person must choose between before the app can work in one, or
 * an empty list when it already can. A person in two clients, out of support
 * mode, sees both at once: screens made for one client, the record switch and
 * the assistant's follows and brief are then off (tenancy.surface_caller and
 * ops.assistant_client each need a single client).
 */
export function clientsToChoose(me: WorkingClientInput): ClientRef[] {
  if (me.impersonating) return [];
  const open = switchableClients(me.clients);
  return open.length > 1 ? open : [];
}

/** The clients staff can switch to, by name. Inactive clients cannot be opened. */
export function switchableClients(all: ClientRef[]): ClientRef[] {
  return all
    .filter((client) => client.isActive !== false)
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
