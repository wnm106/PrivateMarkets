/**
 * The client a signed-in person is working in, for the account block.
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
 * The client this sign-in entered (tenancy.session_clients). Every page runs in
 * one: the sign-in gate (lib/client-gate.ts) sends a sign-in that entered none
 * to choose first, so "No client chosen" shows only for a moment, if at all.
 */
export function workingClient(me: WorkingClientInput): WorkingClient {
  if (me.workingClient) return { label: me.workingClient.clientName, clientId: me.workingClient.clientId };
  return { label: 'No client chosen', clientId: null };
}

/** The clients a person can enter: their own accounts, by name. */
export function switchableClients(memberships: Membership[]): ClientRef[] {
  return memberships
    .map((membership) => ({ id: membership.clientId, clientName: membership.clientName }))
    .sort((a, b) => a.clientName.localeCompare(b.clientName));
}
