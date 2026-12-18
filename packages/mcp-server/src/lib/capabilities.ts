import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * What a signed-in person may do in the clients their current session may act
 * in, read from the one interpreter (tenancy.has_permission) through the
 * database's tenancy.my_capabilities function.
 *
 * This is for offering tools, explaining a refusal and failing early. It is
 * not the authority: every tool still runs as the caller and the database's
 * row security and permission checks decide each read and write. Record ACLs,
 * domain scope and view scope are not client-wide capabilities, so those are
 * answered when a tool actually runs.
 */

export interface PermissionInfo {
  code: string;
  area: string | null;
  label: string;
  description: string | null;
  sortOrder: number;
}

/** One row of the tenancy.my_capabilities result. */
export interface CapabilityRow {
  client_id?: unknown;
  permission_code?: unknown;
  area?: unknown;
  label?: unknown;
  description?: unknown;
  sort_order?: unknown;
  allowed?: unknown;
}

/** A tool's client-wide right: a permission code, or null when membership is enough. */
export interface ToolPermissionRule {
  permission: string | null;
  /** Other permission codes the database also accepts for this action (an OR check). */
  alsoAccepted?: readonly string[];
  /** Platform tenant admins pass too, as the database's OR checks do (for example can_manage_view_scopes). */
  tenantAdmin?: boolean;
  /** Only platform tenant admins pass (no catalogue permission grants it, as certification). */
  tenantAdminOnly?: boolean;
  /** Conditional detail for the model (for example, one option needs another right). */
  note?: string;
}

export interface CapabilityToolRef {
  name: string;
  permission?: string | null;
}

/**
 * The capabilities a signed-in caller holds in the client(s) this request may
 * act in. `allows` answers for the whole set; when a client is named it answers
 * for that client alone.
 */
export class CallerCapabilities {
  readonly resolved: boolean;
  readonly tenantAdmin: boolean;
  readonly clientIds: readonly string[];
  readonly failure?: string;
  private readonly allowedByPermission: Map<string, Set<string>>;
  private readonly catalog: Map<string, PermissionInfo>;

  private constructor(options: {
    resolved: boolean;
    tenantAdmin: boolean;
    clientIds: readonly string[];
    allowedByPermission: Map<string, Set<string>>;
    catalog: Map<string, PermissionInfo>;
    failure?: string;
  }) {
    this.resolved = options.resolved;
    this.tenantAdmin = options.tenantAdmin;
    this.clientIds = Object.freeze([...options.clientIds]);
    this.allowedByPermission = options.allowedByPermission;
    this.catalog = options.catalog;
    this.failure = options.failure;
  }

  /** Build from the rows tenancy.my_capabilities returned. */
  static fromRows(data: unknown, requestedClientId: string | null = null, tenantAdmin = false): CallerCapabilities {
    const rows = (Array.isArray(data) ? data : []) as CapabilityRow[];
    const clientIds = new Set<string>();
    const allowedByPermission = new Map<string, Set<string>>();
    const catalog = new Map<string, PermissionInfo>();
    for (const row of rows) {
      const clientId = typeof row.client_id === 'string' ? row.client_id : '';
      const code = typeof row.permission_code === 'string' ? row.permission_code : '';
      if (!clientId || !code) continue;
      // The database filters to the client when one is asked for. This guard
      // keeps a misbehaving response from granting a different client's right.
      if (requestedClientId && clientId !== requestedClientId) continue;
      clientIds.add(clientId);
      const label = typeof row.label === 'string' && row.label.trim() ? row.label.trim() : code;
      const existing = catalog.get(code);
      if (!existing || existing.label === existing.code) {
        catalog.set(code, {
          code,
          area: typeof row.area === 'string' ? row.area : existing?.area ?? null,
          label,
          description: typeof row.description === 'string' ? row.description : existing?.description ?? null,
          sortOrder: typeof row.sort_order === 'number' ? row.sort_order : existing?.sortOrder ?? 1000,
        });
      }
      if (row.allowed === true) {
        const clients = allowedByPermission.get(code) ?? new Set<string>();
        clients.add(clientId);
        allowedByPermission.set(code, clients);
      }
    }
    return new CallerCapabilities({
      resolved: true,
      tenantAdmin,
      clientIds: [...clientIds],
      allowedByPermission,
      catalog,
    });
  }

  /** Fail closed: a capability read that failed grants nothing that needs a right. */
  static unresolved(clientId: string | null = null, reason = 'Capabilities could not be checked.', tenantAdmin = false): CallerCapabilities {
    return new CallerCapabilities({
      resolved: false,
      tenantAdmin,
      clientIds: clientId ? [clientId] : [],
      allowedByPermission: new Map(),
      catalog: new Map(),
      failure: reason,
    });
  }

  /** For tests and membership-only surfaces: explicit permissions in explicit clients. */
  static forTest(allowed: readonly string[] | Readonly<Record<string, readonly string[]>>, clientIds?: readonly string[], tenantAdmin = false): CallerCapabilities {
    const catalog = new Map<string, PermissionInfo>();
    const allowedByPermission = new Map<string, Set<string>>();
    const clients = new Set<string>(clientIds ?? []);
    if (Array.isArray(allowed)) {
      const client = clientIds?.[0] ?? 'test-client';
      clients.add(client);
      for (const raw of allowed) {
        if (typeof raw !== 'string') continue;
        const code = raw.trim();
        if (!code) continue;
        catalog.set(code, { code, area: null, label: code, description: null, sortOrder: 1000 });
        allowedByPermission.set(code, new Set([client]));
      }
    } else {
      for (const [code, ids] of Object.entries(allowed)) {
        catalog.set(code, { code, area: null, label: code, description: null, sortOrder: 1000 });
        allowedByPermission.set(code, new Set(ids));
        for (const id of ids) clients.add(id);
      }
    }
    return new CallerCapabilities({
      resolved: true,
      tenantAdmin,
      clientIds: [...clients],
      allowedByPermission,
      catalog,
    });
  }

  /** Whether the caller holds a permission, in one named client or in any client this request may act in. */
  allows(permission: string | null | undefined, clientId?: string | null): boolean {
    if (!permission) return true;
    if (!this.resolved) return false;
    const clients = this.allowedByPermission.get(permission);
    if (!clients || clients.size === 0) return false;
    return clientId ? clients.has(clientId) : true;
  }

  /** Whether a tool's client-wide requirement is met. A null permission means membership is enough. */
  allowsRule(rule: ToolPermissionRule | null | undefined, clientId?: string | null): boolean {
    if (!rule) return true;
    if (rule.tenantAdminOnly) return this.resolved && this.tenantAdmin;
    if (rule.permission === null) return true;
    const codes = [rule.permission, ...(rule.alsoAccepted ?? [])];
    if (codes.some((code) => this.allows(code, clientId))) return true;
    return this.resolved && this.tenantAdmin && rule.tenantAdmin === true;
  }

  /** The permission catalogue row, when the session could read it. */
  info(code: string): PermissionInfo | undefined {
    return this.catalog.get(code);
  }

  /** A short, business-readable name for a right, for the model and a refusal message. */
  labelOf(code: string): string {
    const info = this.catalog.get(code);
    return info?.label && info.label !== code ? info.label : code;
  }

  /** The catalogue description, or the label when there is none. */
  descriptionOf(code: string): string {
    const info = this.catalog.get(code);
    return info?.description?.trim() || info?.label || code;
  }

  /** Capabilities held in one client, useful for a capability summary. */
  codesForClient(clientId: string): string[] {
    const out: string[] = [];
    for (const [code, clients] of this.allowedByPermission) {
      if (clients.has(clientId)) out.push(code);
    }
    return out.sort();
  }
}

/**
 * Fallback for a database that has not applied 20270708100000_my_capabilities
 * yet: read the permission catalogue and ask tenancy.has_permission for each
 * right. It is slower, so only a failed my_capabilities call reaches it, and
 * it still resolves through the one interpreter.
 */
async function resolveCapabilitiesWithoutFunction(
  supabase: SupabaseClient,
  clientId: string | null,
  tenantAdmin: boolean,
): Promise<CallerCapabilities | null> {
  try {
    const { data: clientRows, error: clientError } = await supabase.schema('tenancy').rpc('current_client_ids');
    if (clientError) return null;
    const allClients = clientIdsFromRows(clientRows);
    const clients = clientId ? allClients.filter((id: string) => id === clientId) : allClients;
    if (clients.length === 0) return CallerCapabilities.fromRows([], clientId, tenantAdmin);

    const { data: catalogue, error: catalogueError } = await supabase
      .schema('tenancy')
      .from('permissions')
      .select('permission_code, area, label, description, sort_order')
      .order('sort_order', { ascending: true });
    if (catalogueError) return null;
    const rows = (Array.isArray(catalogue) ? catalogue : []) as Array<Record<string, unknown>>;
    if (rows.length === 0) return null;

    const checks = await Promise.all(
      clients.flatMap((cid: string) =>
        rows.map(async (permission) => {
          const code = typeof permission.permission_code === 'string' ? permission.permission_code : '';
          if (!code) return null;
          const { data, error } = await supabase
            .schema('tenancy')
            .rpc('has_permission', { p_client_id: cid, p_permission_code: code });
          if (error) return null;
          return {
            client_id: cid,
            permission_code: code,
            area: permission.area,
            label: permission.label,
            description: permission.description,
            sort_order: permission.sort_order,
            allowed: data === true,
          };
        }),
      ),
    );
    if (checks.some((check) => check === null)) return null;
    return CallerCapabilities.fromRows(checks, clientId, tenantAdmin);
  } catch {
    return null;
  }
}

async function readTenantAdmin(supabase: SupabaseClient): Promise<boolean> {
  try {
    const { data, error } = await supabase.schema('tenancy').rpc('is_tenant_admin');
    return !error && data === true;
  } catch {
    return false;
  }
}

function clientIdsFromRows(data: unknown): string[] {
  if (!Array.isArray(data)) return [];
  const ids = new Set<string>();
  for (const row of data) {
    const value = typeof row === 'string' ? row : row && typeof row === 'object' ? Object.values(row)[0] : null;
    if (typeof value === 'string' && value) ids.add(value);
  }
  return [...ids].sort();
}

/** Reads the caller's capabilities as the caller. Never throws; a failed read fails closed. */
export async function resolveCallerCapabilities(
  supabase: SupabaseClient | null | undefined,
  clientId: string | null = null,
): Promise<CallerCapabilities> {
  if (!supabase) return CallerCapabilities.unresolved(clientId, 'No database identity.');
  try {
    const [capsResult, tenantAdmin] = await Promise.all([
      supabase.schema('tenancy').rpc('my_capabilities', { p_client_id: clientId }),
      readTenantAdmin(supabase),
    ]);
    const { data, error } = capsResult;
    if (!error) return CallerCapabilities.fromRows(data, clientId, tenantAdmin);
    const fallback = await resolveCapabilitiesWithoutFunction(supabase, clientId, tenantAdmin);
    if (fallback) return fallback;
    return CallerCapabilities.unresolved(clientId, error.message || 'Capabilities could not be checked.', tenantAdmin);
  } catch (error) {
    const tenantAdmin = await readTenantAdmin(supabase);
    const fallback = await resolveCapabilitiesWithoutFunction(supabase, clientId, tenantAdmin);
    if (fallback) return fallback;
    return CallerCapabilities.unresolved(clientId, error instanceof Error ? error.message : String(error), tenantAdmin);
  }
}

export class ToolNotAllowedError extends Error {
  readonly code = 'TOOL_NOT_ALLOWED';

  constructor(
    readonly tool: string,
    readonly permission: string | null,
    readonly label: string,
    readonly reason = 'not_allowed',
  ) {
    super(toolNotAllowedMessage(tool, permission, label, reason));
    this.name = 'ToolNotAllowedError';
  }
}

/** Why a tool is not in the caller's list, in words the model can pass on. */
export function toolNotAllowedReason(
  tool: string,
  rule: ToolPermissionRule | null | undefined,
  capabilities: CallerCapabilities,
): ToolNotAllowedError | null {
  if (!rule) return null;
  if (rule.tenantAdminOnly) {
    if (!capabilities.resolved) return new ToolNotAllowedError(tool, null, 'platform administrator', 'unresolved');
    return capabilities.tenantAdmin ? null : new ToolNotAllowedError(tool, null, 'platform administrator', 'tenant_admin');
  }
  if (rule.permission === null) return null;
  if (!capabilities.resolved) return new ToolNotAllowedError(tool, rule.permission, capabilities.labelOf(rule.permission), 'unresolved');
  const codes = [rule.permission, ...(rule.alsoAccepted ?? [])];
  if (codes.some((code) => capabilities.allows(code))) return null;
  if (rule.tenantAdmin === true && capabilities.tenantAdmin) return null;
  return new ToolNotAllowedError(tool, rule.permission, capabilities.labelOf(rule.permission), 'not_allowed');
}

/** One readable refusal; it names the right rather than leaking tool internals. */
export function toolNotAllowedMessage(tool: string, permission: string | null, label: string, reason = 'not_allowed'): string {
  if (reason === 'unresolved') {
    return `Your permissions could not be checked, so ${tool} is not available. Nothing was done. Do not retry; ask an administrator to check the connection.`;
  }
  if (reason === 'tenant_admin') {
    return `Only a tapestr.ai platform administrator can use ${tool}. Nothing was done. Do not retry.`;
  }
  if (!permission) return `You do not have permission to use ${tool}. Nothing was done.`;
  const named = label && label !== permission ? `"${label}" (${permission})` : `"${permission}"`;
  return `You do not have permission to use ${tool}. It needs the ${named} permission. Nothing was done. Do not retry; ask a client administrator to grant it.`;
}

/**
 * The capability part of a model prompt. It names only rights the caller does
 * not hold, so the model can explain an unavailable action without being
 * offered it as a tool.
 */
export function capabilityPromptBlock(capabilities: CallerCapabilities, blockedPermissions: readonly string[]): string {
  if (!capabilities.resolved) {
    return '\n\n## This person\'s permissions\nYour permissions could not be checked, so only tools that need no client permission are offered. If the person asks for anything else, say you cannot check their access and nothing was done.';
  }
  const unique = [...new Set(blockedPermissions.filter((code): code is string => !!code))];
  const lines = [
    '\n\n## This person\'s permissions',
    'Only the tools offered above can be called on this connection. If a tool is not offered, do not call it, do not say it was done, and do not ask the person to confirm a change that needs it.',
  ];
  if (unique.length) {
    const infos = unique.map((code) => capabilities.info(code) ?? { code, label: code, sortOrder: 1000, area: null, description: null });
    infos.sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
    const named = infos.map((info) => (info.label && info.label !== info.code ? `${info.label} (${info.code})` : info.code));
    lines.push(`This person does not have: ${named.join('; ')}.`);
    lines.push('When a request needs one of those rights, tell the person plainly that you cannot do it for them and name the right; a client administrator can grant it. Do not propose or promise that action.');
  }
  if (capabilities.clientIds.length > 1) {
    lines.push('Their rights can differ between clients; if a tool is refused for one client, say so and do not retry.');
  }
  return lines.join('\n');
}

/** Blocked rights among the tools a surface would otherwise offer in this context. */
export function blockedPermissionsFor(
  tools: readonly CapabilityToolRef[],
  capabilities: CallerCapabilities,
  rules: (name: string) => ToolPermissionRule | null | undefined,
): string[] {
  const blocked = new Set<string>();
  for (const tool of tools) {
    if (tool.permission === null) continue;
    const rule = rules(tool.name);
    if (!rule || rule.permission === null) continue;
    if (!capabilities.allows(rule.permission)) blocked.add(rule.permission);
  }
  return [...blocked];
}
