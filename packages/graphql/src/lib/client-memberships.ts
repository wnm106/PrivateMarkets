/**
 * The clients a signed-in person has their own account in, and the one this
 * sign-in is in, from tenancy.my_clients. A client is entered only through one
 * of these: there is no way to view a client without an account in it.
 */
export interface MembershipRow {
  client_id: string;
  client_code: string;
  client_name: string;
  is_current: boolean;
  last_entered_at: string | null;
}

export interface ClientMembership {
  clientId: string;
  clientCode: string;
  clientName: string;
  isCurrent: boolean;
  lastEnteredAt: string | null;
}

export interface WorkingClient {
  clientId: string;
  clientCode: string;
  clientName: string;
}

export function membershipFields(rows: MembershipRow[] | null | undefined): {
  memberships: ClientMembership[];
  workingClient: WorkingClient | null;
} {
  const memberships = (rows || []).map((row) => ({
    clientId: row.client_id,
    clientCode: row.client_code,
    clientName: row.client_name,
    isCurrent: row.is_current === true,
    lastEnteredAt: row.last_entered_at ?? null,
  }));
  const current = memberships.find((row) => row.isCurrent);
  return {
    memberships,
    workingClient: current ? { clientId: current.clientId, clientCode: current.clientCode, clientName: current.clientName } : null,
  };
}
