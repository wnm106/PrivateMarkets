import { Context } from '../context';
import { clientNameMap } from './schema-scope';
import { runGrid } from '../lib/data-query-engine';
import {
  parseSettingsRow,
  parseTree,
  settingsError,
  shapeAliases,
  shapeFields,
  usageCounts,
  usageRequests,
  type ClientCatalogRow,
  type ClientCatalogTreeType,
} from '../lib/client-catalog';

/**
 * A client's catalog: what it calls each entity type and field, and what it
 * turns off. The Clients, Users & Roles screen manages a named client as a
 * tree; the database checks the caller may see and change that client
 * (public.client_catalog_tree, public.client_set_*). A field's own editor
 * renames it for the client the session is working in.
 */

/** One entity type of a client's tree, with its sections and fields. Null when the type is not in the tree. */
async function readType(context: Context, clientId: string, domainCode: string): Promise<ClientCatalogTreeType | null> {
  const { data, error } = await context.supabase.rpc('client_catalog_tree', {
    p_client_id: clientId,
    p_domain_code: domainCode,
  });
  if (error) throw new Error(settingsError(error.message));
  return parseTree(data).types[0] ?? null;
}

function failed(error: unknown, field: string) {
  return {
    success: false,
    type: null,
    errors: [{ field, message: settingsError((error as Error)?.message), code: 'CLIENT_CATALOG_FAILED' }],
  };
}

/** Run one change for a client, then answer with the entity type as it now stands. */
async function changeType(
  context: Context,
  args: { clientId: string; domainCode: string },
  field: string,
  change: (clientId: string, domainCode: string) => PromiseLike<{ error: { message: string } | null }>,
) {
  try {
    const clientId = String(args.clientId || '').trim();
    const domainCode = String(args.domainCode || '').trim();
    if (!clientId || !domainCode) throw new Error('A client and an entity type are required.');
    const { error } = await change(clientId, domainCode);
    if (error) throw error;
    return { success: true, errors: [], type: await readType(context, clientId, domainCode) };
  } catch (error) {
    return failed(error, field);
  }
}

/**
 * How many records of one entity type hold a value in each field, for the
 * client the session is working in. The grid runs as the caller, so the count
 * is that client's only while the session is working in it.
 */
async function presentSettings(context: Context, row: ClientCatalogRow) {
  const { supabase } = context;
  const { data, error } = await supabase.rpc('get_attributes_with_aggregation', { p_domain_code: row.domain_code });
  if (error) throw new Error(settingsError(error.message));
  const attributes: Array<Record<string, any>> = Array.isArray(data) ? data : (data ? JSON.parse(data as any) : []);

  // The count is a help, not a condition: a field list without counts still works.
  let usage: Map<string, number> | null = null;
  let recordCount: number | null = null;
  if (attributes.length > 0) {
    try {
      const results = await Promise.all(
        usageRequests(row.domain_code, attributes.map((attribute) => String(attribute.attribute_code)))
          .map((request) => runGrid(supabase, request)),
      );
      usage = usageCounts(results.map((result) => result.rows?.[0]));
      recordCount = results.length > 0 ? Number(results[0].matched ?? 0) : null;
    } catch (usageError) {
      console.error('[clientCatalogSettings] usage count failed:', (usageError as Error).message);
    }
  }

  const names = row.client_id ? await clientNameMap(context, [row.client_id]) : new Map<string, string>();
  return {
    clientId: row.client_id,
    clientName: row.client_id ? names.get(row.client_id) ?? null : null,
    canEdit: row.can_edit,
    domainCode: row.domain_code,
    catalogName: row.catalog_name,
    displayName: row.display_name,
    recordCount,
    aliases: shapeAliases(row.aliases),
    fields: shapeFields(attributes, row.hidden_attribute_ids, usage),
  };
}

export const clientCatalogResolvers = {
  Query: {
    clientCatalogTree: async (_: unknown, args: { clientId: string }, context: Context) => {
      const clientId = String(args.clientId || '').trim();
      if (!clientId) throw new Error('A client is required.');
      const { data, error } = await context.supabase.rpc('client_catalog_tree', { p_client_id: clientId, p_domain_code: null });
      if (error) throw new Error(settingsError(error.message));
      const tree = parseTree(data);
      const names = await clientNameMap(context, [tree.clientId]);
      return { ...tree, clientName: names.get(tree.clientId) ?? null };
    },

    clientCatalogType: async (_: unknown, args: { clientId: string; domainCode: string }, context: Context) =>
      readType(context, String(args.clientId || '').trim(), String(args.domainCode || '').trim()),

    clientCatalogSettings: async (_: unknown, args: { domainCode: string }, context: Context) => {
      const domainCode = String(args.domainCode || '').trim();
      if (!domainCode) throw new Error('An entity type is required.');
      const { data, error } = await context.supabase.rpc('client_catalog_settings', { p_domain_code: domainCode });
      if (error) throw new Error(settingsError(error.message));
      return presentSettings(context, parseSettingsRow(data));
    },

    /** The one client this session is working in, for a screen that edits that client's own names. */
    sessionCatalogClient: async (_: unknown, __: unknown, context: Context) => {
      const { data, error } = await context.supabase.rpc('session_catalog_client');
      // A database without the function yet has no client names to edit.
      if (error || !data) return { clientId: null, clientName: null, canEdit: false };
      const row = (typeof data === 'string' ? JSON.parse(data) : data) as { client_id?: string | null; can_edit?: boolean };
      const clientId = row.client_id ? String(row.client_id) : null;
      const names = clientId ? await clientNameMap(context, [clientId]) : new Map<string, string>();
      return { clientId, clientName: clientId ? names.get(clientId) ?? null : null, canEdit: row.can_edit === true };
    },
  },

  Mutation: {
    setClientTypeHidden: (_: unknown, args: { clientId: string; domainCode: string; hidden: boolean }, context: Context) =>
      changeType(context, args, 'hidden', (clientId, domainCode) =>
        context.supabase.rpc('client_set_domains_hidden', {
          p_client_id: clientId,
          p_domain_codes: [domainCode],
          p_hidden: args.hidden === true,
        })),

    setClientFieldsHidden: (
      _: unknown,
      args: { clientId: string; domainCode: string; attributeIds: string[]; hidden: boolean },
      context: Context,
    ) =>
      changeType(context, args, 'attributeIds', async (clientId) => {
        const ids = [...new Set((args.attributeIds || []).map(String).filter(Boolean))];
        if (ids.length === 0) return { error: null };
        return context.supabase.rpc('client_set_attributes_hidden', {
          p_client_id: clientId,
          p_attribute_ids: ids,
          p_hidden: args.hidden === true,
        });
      }),

    setClientTypeName: (
      _: unknown,
      args: { clientId: string; domainCode: string; displayName?: string | null },
      context: Context,
    ) =>
      changeType(context, args, 'displayName', (clientId, domainCode) =>
        context.supabase.rpc('client_set_domain_label', {
          p_client_id: clientId,
          p_domain_code: domainCode,
          p_display_name: args.displayName ?? '',
        })),

    addClientTypeWord: (_: unknown, args: { clientId: string; domainCode: string; label: string }, context: Context) =>
      changeType(context, args, 'label', (clientId, domainCode) =>
        context.supabase.rpc('client_add_domain_alias', {
          p_client_id: clientId,
          p_domain_code: domainCode,
          p_label: args.label ?? '',
        })),

    removeClientTypeWord: (_: unknown, args: { clientId: string; domainCode: string; aliasId: string }, context: Context) =>
      changeType(context, args, 'aliasId', (clientId) =>
        context.supabase.rpc('client_remove_domain_alias', { p_client_id: clientId, p_alias_id: args.aliasId })),

    /** What the client the session is working in calls a field. A blank name clears it. */
    setClientFieldName: async (_: unknown, args: { attributeId: string; displayName?: string | null }, context: Context) => {
      try {
        const { error } = await context.supabase.rpc('set_client_attribute_label', {
          p_attribute_id: args.attributeId,
          p_display_name: args.displayName ?? '',
        });
        if (error) throw error;
        return { success: true, errors: [] };
      } catch (error) {
        return {
          success: false,
          errors: [{ field: 'displayName', message: settingsError((error as Error)?.message), code: 'CLIENT_CATALOG_FAILED' }],
        };
      }
    },
  },
};
