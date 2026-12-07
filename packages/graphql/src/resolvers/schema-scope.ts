import { Context } from '../context';

function tenancy(context: Context) {
  return (context.supabaseAdmin ?? context.supabase).schema('tenancy');
}

interface CallerClients {
  isTenantAdmin: boolean;
  impersonatingId: string | null;
  memberIds: string[];
}

async function readCallerClients(context: Context): Promise<CallerClients | null> {
  if (!context.user?.id) return null;

  const userId = context.user.id;
  const db = tenancy(context);
  const [
    { data: profile, error: profileError },
    { data: impersonation, error: impersonationError },
    { data: memberships, error: membershipError },
  ] = await Promise.all([
    db.from('profiles').select('is_tenant_admin').eq('id', userId).maybeSingle(),
    db.from('impersonation_sessions')
      .select('client_id')
      .eq('admin_user_id', userId)
      .is('ended_at', null)
      // A support session that has run out no longer scopes anything (tenancy.active_impersonation_client_id).
      .gt('expires_at', new Date().toISOString())
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    db.from('client_users').select('client_id').eq('user_id', userId).eq('is_active', true),
  ]);

  if (profileError) throw profileError;
  if (impersonationError) throw impersonationError;
  if (membershipError) throw membershipError;

  return {
    isTenantAdmin: profile?.is_tenant_admin === true,
    impersonatingId: impersonation?.client_id ?? null,
    memberIds: (memberships || []).map((row: { client_id: string }) => row.client_id),
  };
}

/** The client whose surface overlays the global catalog. Null means use the global rows. */
export async function activeSurfaceClientId(context: Context): Promise<string | null> {
  const caller = await readCallerClients(context);
  if (!caller) return null;
  if (caller.impersonatingId) return caller.impersonatingId;
  if (caller.memberIds.length === 1) return caller.memberIds[0];
  return null;
}

export interface EntityClientCaller {
  isTenantAdmin: boolean;
  impersonatingId: string | null;
  memberIds: string[];
}

/**
 * The client that owns a new entity record.
 * An explicit id is kept when the caller is allowed to use it.
 * Otherwise the record inherits the client they are working in:
 * the simulated client, or their only membership.
 */
export async function resolveEntityClientId(context: Context, requested?: string | null): Promise<string> {
  const caller = await readCallerClients(context);
  if (!caller) throw new Error('Not authenticated');
  return inheritEntityClientId(caller, requested);
}

export function inheritEntityClientId(caller: EntityClientCaller, requested?: string | null): string {
  const requestedId = requested || null;
  if (caller.impersonatingId) {
    if (requestedId && requestedId !== caller.impersonatingId) {
      throw new Error('While simulating a client, new records belong to that client.');
    }
    return caller.impersonatingId;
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
 * A tenant admin who is not simulating a client may leave schema rows global.
 * Entity records always belong to a client.
 */
export async function resolveSchemaClientId(
  context: Context,
  requested: string | null | undefined,
  options: { required: boolean }
): Promise<string | null> {
  const caller = await readCallerClients(context);
  if (!caller) throw new Error('Not authenticated');

  const { isTenantAdmin, impersonatingId, memberIds } = caller;
  const requestedId = requested || null;

  if (impersonatingId) {
    if (requestedId && requestedId !== impersonatingId) {
      throw new Error('While simulating a client, new definitions belong to that client.');
    }
    return impersonatingId;
  }

  if (requestedId) {
    if (!isTenantAdmin && !memberIds.includes(requestedId)) {
      throw new Error('You cannot add definitions for that client.');
    }
    return requestedId;
  }

  if (options.required) {
    if (!isTenantAdmin && memberIds.length === 1) return memberIds[0];
    throw new Error('Choose a client for this entity.');
  }

  if (isTenantAdmin) return null;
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
 * admin outside support mode; a client's row only by someone working in that
 * client with edit rights. Row-level security drops the row silently, so the
 * editor would otherwise see PostgREST's "Cannot coerce the result to a single
 * JSON object".
 */
export function schemaRowWriteRefusal(
  caller: Pick<CallerClients, 'isTenantAdmin' | 'impersonatingId'> | null,
  row: { name: string; clientId: string | null; clientName?: string | null } | null,
  workingInName?: string | null,
): string {
  if (!row) return 'That field no longer exists, or you cannot see it. Reload the page and try again.';
  if (!row.clientId) {
    if (caller?.isTenantAdmin && caller.impersonatingId) {
      const where = workingInName ? ` while you are in support mode for ${workingInName}` : ' while you are in support mode';
      return `${row.name} is a shared field used by every client, so it cannot be changed${where}. Choose Leave support mode in your user menu, then save again.`;
    }
    return `${row.name} is a shared field used by every client. Only a tapestr.ai tenant admin can change it.`;
  }
  const owner = row.clientName || 'its client';
  return `${row.name} belongs to ${owner}. You need edit rights while working in ${owner} to change it.`;
}

/** Reads the row and the caller, then says why a schema write changed nothing. */
export async function explainSchemaRowRefusal(
  context: Context,
  row: { name: string; clientId: string | null } | null,
): Promise<string> {
  const caller = await readCallerClients(context).catch(() => null);
  const ids = [row?.clientId, caller?.impersonatingId];
  const names = await clientNameMap(context, ids);
  return schemaRowWriteRefusal(
    caller,
    row ? { ...row, clientName: row.clientId ? names.get(row.clientId) ?? null : null } : null,
    caller?.impersonatingId ? names.get(caller.impersonatingId) ?? null : null,
  );
}
