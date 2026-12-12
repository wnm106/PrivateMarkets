import { Context } from '../context';

function tenancy(context: Context) {
  return (context.supabaseAdmin ?? context.supabase).schema('tenancy');
}

interface CallerClients {
  isTenantAdmin: boolean;
  /** The client this sign-in entered (tenancy.session_clients), or null. */
  workingClientId: string | null;
  memberIds: string[];
}

async function readCallerClients(context: Context): Promise<CallerClients | null> {
  if (!context.user?.id) return null;

  const userId = context.user.id;
  const db = tenancy(context);
  const [
    { data: profile, error: profileError },
    { data: memberships, error: membershipError },
  ] = await Promise.all([
    db.from('profiles').select('is_tenant_admin').eq('id', userId).maybeSingle(),
    // With the caller's JWT: which client this sign-in is in depends on its session id.
    context.supabase.rpc('my_clients'),
  ]);

  if (profileError) throw profileError;
  if (membershipError) throw membershipError;

  const rows = (memberships || []) as Array<{ client_id: string; is_current: boolean }>;
  return {
    isTenantAdmin: profile?.is_tenant_admin === true,
    workingClientId: rows.find((row) => row.is_current)?.client_id ?? null,
    memberIds: rows.map((row) => row.client_id),
  };
}

/** The client whose surface overlays the global catalog. Null means use the global rows. */
export async function activeSurfaceClientId(context: Context): Promise<string | null> {
  const caller = await readCallerClients(context);
  if (!caller) return null;
  if (caller.workingClientId) return caller.workingClientId;
  if (caller.memberIds.length === 1) return caller.memberIds[0];
  return null;
}

export interface EntityClientCaller {
  isTenantAdmin: boolean;
  workingClientId: string | null;
  memberIds: string[];
}

/**
 * The client that owns a new entity record.
 * An explicit id is kept when the caller is allowed to use it.
 * Otherwise the record inherits the client they are working in:
 * the client this sign-in entered, or their only membership.
 */
export async function resolveEntityClientId(context: Context, requested?: string | null): Promise<string> {
  const caller = await readCallerClients(context);
  if (!caller) throw new Error('Not authenticated');
  return inheritEntityClientId(caller, requested);
}

export function inheritEntityClientId(caller: EntityClientCaller, requested?: string | null): string {
  const requestedId = requested || null;
  if (caller.workingClientId) {
    if (requestedId && requestedId !== caller.workingClientId) {
      throw new Error('New records belong to the client you are working in. Switch client to add records elsewhere.');
    }
    return caller.workingClientId;
  }
  if (requestedId) {
    if (!caller.isTenantAdmin && !caller.memberIds.includes(requestedId)) {
      throw new Error('You cannot add records for that client.');
    }
    return requestedId;
  }
  if (caller.memberIds.length === 1) return caller.memberIds[0];
  throw new Error('Open the client you are working in before creating a record.');
}

/**
 * Decide which client owns a new schema row or entity.
 * A tenant admin may leave schema rows global.
 * Entity records always belong to a client.
 */
export async function resolveSchemaClientId(
  context: Context,
  requested: string | null | undefined,
  options: { required: boolean }
): Promise<string | null> {
  const caller = await readCallerClients(context);
  if (!caller) throw new Error('Not authenticated');

  const { isTenantAdmin, workingClientId, memberIds } = caller;
  const requestedId = requested || null;

  if (requestedId && workingClientId && requestedId !== workingClientId && !isTenantAdmin) {
    throw new Error('New definitions belong to the client you are working in. Switch client to add definitions elsewhere.');
  }

  if (requestedId) {
    if (!isTenantAdmin && !memberIds.includes(requestedId)) {
      throw new Error('You cannot add definitions for that client.');
    }
    return requestedId;
  }

  if (options.required) {
    if (workingClientId) return workingClientId;
    if (!isTenantAdmin && memberIds.length === 1) return memberIds[0];
    throw new Error('Choose a client for this entity.');
  }

  // A tenant admin's definition is shared unless they name a client.
  if (isTenantAdmin) return null;
  if (workingClientId) return workingClientId;
  if (memberIds.length === 1) return memberIds[0];
  throw new Error('Choose a client for this definition.');
}

export async function clientNameMap(
  context: Context,
  clientIds: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const ids = [...new Set(clientIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();

  const { data, error } = await tenancy(context).from('clients').select('id, client_name').in('id', ids);
  if (error || !data) return new Map();
  return new Map(data.map((row: { id: string; client_name: string }) => [row.id, row.client_name]));
}

export async function withClientNames<T extends { clientId?: string | null }>(
  context: Context,
  rows: T[]
): Promise<Array<T & { clientName: string | null }>> {
  const names = await clientNameMap(context, rows.map((row) => row.clientId));
  return rows.map((row) => ({
    ...row,
    clientName: row.clientId ? names.get(row.clientId) ?? null : null,
  }));
}

/**
 * Why a write to a schema row (an attribute, type or template) changed nothing.
 * Mirrors tenancy.can_write_schema_row: a shared row is written only by a tenant
 * admin; a client's row only by someone working in that client with edit rights. Row-level security drops the row silently, so the
 * editor would otherwise see PostgREST's "Cannot coerce the result to a single
 * JSON object".
 */
export function schemaRowWriteRefusal(
  row: { name: string; clientId: string | null; clientName?: string | null } | null,
): string {
  if (!row) return 'That field no longer exists, or you cannot see it. Reload the page and try again.';
  if (!row.clientId) {
    return `${row.name} is a shared field used by every client. Only a tapestr.ai tenant admin can change it.`;
  }
  const owner = row.clientName || 'its client';
  return `${row.name} belongs to ${owner}. You need edit rights while working in ${owner} to change it.`;
}

/** Reads the row's client, then says why a schema write changed nothing. */
export async function explainSchemaRowRefusal(
  context: Context,
  row: { name: string; clientId: string | null } | null,
): Promise<string> {
  const names = await clientNameMap(context, [row?.clientId]);
  return schemaRowWriteRefusal(
    row ? { ...row, clientName: row.clientId ? names.get(row.clientId) ?? null : null } : null,
  );
}
