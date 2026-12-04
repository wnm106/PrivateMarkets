import { Context } from '../context';
import {
  MY_FOLLOWS,
  callerViewScope,
  forgetCallerViewScope,
  normalizeViewScopeInput,
  scopeGaps,
} from '../lib/view-scope';

/**
 * View scopes (lib/view-scope.ts). Read and written as the caller: row
 * security lets everyone in a client read its scopes, the people who manage
 * its roles define them, and each person sets only their own favorite.
 */

const err = (field: string, message: string, code = 'DATABASE_ERROR') => ({ field, message, code });

function friendly(message: string): string {
  if (/uq_view_scopes_code|duplicate key/i.test(message)) return 'Another scope already uses this code.';
  if (/row-level security/i.test(message)) return 'Only someone who manages this client\'s roles can change its scopes.';
  return message;
}

function mapScope(row: any, populations: any[]) {
  return {
    id: row.id,
    clientId: row.client_id,
    scopeCode: row.scope_code,
    scopeName: row.scope_name,
    description: row.description ?? null,
    displayOrder: row.display_order ?? 0,
    isActive: row.is_active !== false,
    populations: populations
      .filter((p) => p.scope_id === row.id)
      .map((p) => ({
        domainCode: p.domain_code,
        filterId: p.filter_id,
        filterName: p.population_filters?.filter_name ?? null,
        populationCode: p.population_filters?.population_code ?? null,
        certified: !!p.population_filters?.certified_at,
      }))
      .sort((a, b) => a.domainCode.localeCompare(b.domainCode)),
  };
}

async function loadScopes(context: Context, filter: { clientId?: string | null; ids?: string[]; activeOnly?: boolean }) {
  let query = context.supabase.from('view_scopes').select('*');
  if (filter.clientId) query = query.eq('client_id', filter.clientId);
  if (filter.ids) query = query.in('id', filter.ids.length ? filter.ids : ['00000000-0000-0000-0000-000000000000']);
  if (filter.activeOnly) query = query.eq('is_active', true);
  const { data: scopes, error } = await query.order('display_order').order('scope_name');
  if (error) throw new Error(`Failed to read view scopes: ${error.message}`);
  const ids = (scopes || []).map((s: any) => s.id);
  if (!ids.length) return [];
  const { data: populations, error: popError } = await context.supabase
    .from('view_scope_populations')
    .select('scope_id, domain_code, filter_id, population_filters(filter_name, population_code, certified_at)')
    .in('scope_id', ids);
  if (popError) throw new Error(`Failed to read view scope populations: ${popError.message}`);
  return (scopes || []).map((s: any) => mapScope(s, populations || []));
}

async function myViewScope(context: Context, knownClientId?: string | null) {
  // After a pick the client is already known, so its scopes are read alongside the caller's scope.
  const [scope, early] = await Promise.all([
    callerViewScope(context),
    knownClientId ? loadScopes(context, { clientId: knownClientId, activeOnly: true }) : Promise.resolve(null),
  ]);
  const options = early ?? (scope.clientId ? await loadScopes(context, { clientId: scope.clientId, activeOnly: true }) : []);
  return {
    clientId: scope.clientId,
    source: scope.source,
    everyRecord: scope.everyRecord,
    favorite: scope.favorite,
    inForce: scope.scopes.map((s) => ({
      id: s.id,
      scopeCode: s.scopeCode,
      scopeName: s.scopeName,
      system: s.system,
      domainCodes: s.populations.map((p) => p.domainCode),
      // A system scope names its records, so it can say how many of each type it keeps.
      recordCounts: s.populations
        .filter((p) => p.entityIds)
        .map((p) => ({ domainCode: p.domainCode, count: (p.entityIds as string[]).length })),
    })),
    systemScopes: [{
      code: MY_FOLLOWS,
      name: 'My Follows',
      description: 'The records you follow, and the records under one you follow with the records under it. A type you follow nothing of is not narrowed.',
    }],
    gaps: scopeGaps(scope),
    options,
  };
}

export const viewScopeResolvers = {
  Query: {
    viewScopes: async (_: unknown, args: { clientId?: string | null }, context: Context) =>
      loadScopes(context, { clientId: args.clientId ?? null }),

    viewScopeRoleDefaults: async (_: unknown, args: { clientId: string }, context: Context) => {
      const { data, error } = await context.supabase
        .from('view_scope_role_defaults')
        .select('client_id, role_id, scope_id')
        .eq('client_id', args.clientId);
      if (error) throw new Error(`Failed to read role defaults: ${error.message}`);
      return (data || []).map((r: any) => ({ clientId: r.client_id, roleId: r.role_id, scopeId: r.scope_id ?? null }));
    },

    myViewScope: async (_: unknown, __: unknown, context: Context) => myViewScope(context),
  },

  Mutation: {
    saveViewScope: async (_: unknown, args: { id?: string | null; input: any }, context: Context) => {
      const { value, errors } = normalizeViewScopeInput(args.input);
      if (errors.length) return { scope: null, errors };
      const row: Record<string, unknown> = {
        client_id: value.clientId,
        scope_code: value.scopeCode,
        scope_name: value.scopeName,
        description: value.description,
        is_active: value.isActive,
        ...(value.displayOrder != null ? { display_order: value.displayOrder } : {}),
      };
      let scopeId = args.id || null;
      if (scopeId) {
        const { data, error } = await context.supabase.from('view_scopes').update(row).eq('id', scopeId).select('id');
        if (error) return { scope: null, errors: [err('general', friendly(error.message))] };
        if (!data?.length) return { scope: null, errors: [err('id', 'The scope was not found, or you cannot change it.', 'NOT_FOUND')] };
      } else {
        if (context.user?.id) row.created_by = context.user.id;
        const { data, error } = await context.supabase.from('view_scopes').insert(row).select('id').single();
        if (error) return { scope: null, errors: [err('general', friendly(error.message))] };
        scopeId = data.id;
      }

      // Populations: keep the unchanged ones as they are (an uncertified one may
      // stay until it is replaced), drop the ones left out, add or replace the rest.
      const { data: current, error: readError } = await context.supabase
        .from('view_scope_populations')
        .select('domain_code, filter_id')
        .eq('scope_id', scopeId);
      if (readError) return { scope: null, errors: [err('populations', readError.message)] };
      const wanted = new Map(value.populations.map((p) => [p.domainCode, p.filterId]));
      const dropped = (current || []).filter((p: any) => !wanted.has(p.domain_code)).map((p: any) => p.domain_code);
      if (dropped.length) {
        const { error } = await context.supabase.from('view_scope_populations').delete().eq('scope_id', scopeId).in('domain_code', dropped);
        if (error) return { scope: null, errors: [err('populations', friendly(error.message))] };
      }
      const have = new Map((current || []).map((p: any) => [p.domain_code, p.filter_id]));
      const changed = value.populations.filter((p) => have.get(p.domainCode) !== p.filterId);
      if (changed.length) {
        const { error } = await context.supabase.from('view_scope_populations').upsert(
          changed.map((p) => ({ scope_id: scopeId, domain_code: p.domainCode, filter_id: p.filterId, client_id: value.clientId })),
          { onConflict: 'scope_id,domain_code' },
        );
        if (error) return { scope: null, errors: [err('populations', friendly(error.message))] };
      }
      forgetCallerViewScope(context);
      const [scope] = await loadScopes(context, { ids: [scopeId as string] });
      return { scope: scope ?? null, errors: [] };
    },

    deleteViewScope: async (_: unknown, args: { id: string }, context: Context) => {
      const { data, error } = await context.supabase.from('view_scopes').delete().eq('id', args.id).select('id');
      if (error) return { success: false, errors: [err('general', friendly(error.message))] };
      if (!data?.length) return { success: false, errors: [err('id', 'The scope was not found, or you cannot delete it.', 'NOT_FOUND')] };
      forgetCallerViewScope(context);
      return { success: true, errors: [] };
    },

    // A role's default: a scope, every record (everyRecord), or none (neither).
    setViewScopeRoleDefault: async (
      _: unknown,
      args: { clientId: string; roleId: string; scopeId?: string | null; everyRecord?: boolean | null },
      context: Context,
    ) => {
      const scopeId = args.scopeId || null;
      const result = scopeId || args.everyRecord
        ? await context.supabase.from('view_scope_role_defaults').upsert(
          { client_id: args.clientId, role_id: args.roleId, scope_id: scopeId },
          { onConflict: 'client_id,role_id' },
        ).select('role_id')
        : await context.supabase.from('view_scope_role_defaults').delete()
          .eq('client_id', args.clientId).eq('role_id', args.roleId).select('role_id');
      if (result.error) return { success: false, errors: [err('general', friendly(result.error.message))] };
      if ((scopeId || args.everyRecord) && !result.data?.length) {
        return { success: false, errors: [err('roleId', 'Only someone who manages this client\'s roles can set its defaults.', 'FORBIDDEN')] };
      }
      forgetCallerViewScope(context);
      return { success: true, errors: [] };
    },

    // The caller's favorite: a scope, a system scope (My Follows), every
    // record (everyRecord), or none of them, which leaves their roles'
    // defaults. Picking a scope for a visit saves nothing: the app sends it
    // with each request (X-View-Scope).
    setFavoriteViewScope: async (
      _: unknown,
      args: { scopeId?: string | null; systemScope?: string | null; everyRecord?: boolean | null },
      context: Context,
    ) => {
      const { clientId } = await callerViewScope(context);
      if (!clientId || !context.user?.id) throw new Error('Choose a client to work in first.');
      const systemScope = args.systemScope ? String(args.systemScope).toUpperCase() : null;
      if (systemScope && systemScope !== MY_FOLLOWS) throw new Error(`There is no system scope ${args.systemScope}.`);
      const scopeId = systemScope ? null : args.scopeId || null;
      const save = (row: Record<string, unknown>) => context.supabase.from('view_scope_choices').upsert(
        { client_id: clientId, user_id: context.user!.id, ...row },
        { onConflict: 'client_id,user_id' },
      );
      let { error } = scopeId || systemScope || args.everyRecord
        ? await save({ scope_id: scopeId, system_scope: systemScope })
        : await context.supabase.from('view_scope_choices').delete().eq('client_id', clientId).eq('user_id', context.user.id);
      // A database before 20261210120000 has no system_scope: a defined scope or every record is still saved.
      if (error && !systemScope && /system_scope/.test(error.message)) ({ error } = await save({ scope_id: scopeId }));
      if (error) throw new Error(friendly(error.message));
      forgetCallerViewScope(context);
      return myViewScope(context, clientId);
    },
  },
};
