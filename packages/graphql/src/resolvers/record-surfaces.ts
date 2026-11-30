import { Context } from '../context';
import { surfaceNameProblem, surfaceUrlProblem } from '../lib/record-surfaces';

const TABLE = 'record_surfaces';

function mapRow(row: any) {
  return {
    id: row.id,
    clientId: row.client_id ?? null,
    domainCode: row.domain_code,
    surfaceName: row.surface_name ?? null,
    surfaceUrl: row.surface_url ?? null,
  };
}

// Row-level security decides who may write (tenancy.can_manage_record_surfaces).
function refused(error: { code?: string; message: string }) {
  return error.code === '42501'
    ? new Error('You cannot change record surfaces here. A client administrator or platform staff can.')
    : new Error(`Failed to save the record surface: ${error.message}`);
}

export const recordSurfaceResolvers = {
  Query: {
    recordSurfaces: async (_: unknown, __: unknown, { supabase }: Context) => {
      const { data, error } = await supabase.from(TABLE).select('*').order('domain_code');
      if (error) throw new Error(`Failed to list record surfaces: ${error.message}`);
      return (data || []).map(mapRow);
    },
  },
  Mutation: {
    saveRecordSurface: async (
      _: unknown,
      args: { input: { clientId?: string | null; domainCode: string; surfaceName?: string | null; surfaceUrl?: string | null } },
      { supabase, user }: Context,
    ) => {
      const clientId = args.input.clientId || null;
      const domainCode = args.input.domainCode.trim();
      const url = args.input.surfaceUrl?.trim() || null;
      const name = url ? (args.input.surfaceName || '').trim() : null;
      if (!domainCode) throw new Error('Choose an entity type.');
      if (url) {
        const problem = surfaceNameProblem(name || '') || surfaceUrlProblem(url);
        if (problem) throw new Error(problem);
      } else if (!clientId) {
        throw new Error('The default for every client needs a surface. Remove it to open records on the record page.');
      }
      const { data, error } = await supabase
        .from(TABLE)
        .upsert(
          {
            client_id: clientId,
            domain_code: domainCode,
            surface_name: name,
            surface_url: url,
            updated_by: user?.id ?? null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'client_id,domain_code' },
        )
        .select('*')
        .single();
      if (error) throw refused(error);
      return mapRow(data);
    },

    removeRecordSurface: async (
      _: unknown,
      args: { clientId?: string | null; domainCode: string },
      { supabase }: Context,
    ) => {
      const query = supabase.from(TABLE).delete().eq('domain_code', args.domainCode);
      const scoped = args.clientId ? query.eq('client_id', args.clientId) : query.is('client_id', null);
      const { data, error } = await scoped.select('id');
      if (error) throw refused(error);
      // A delete the caller may not make removes nothing and raises nothing.
      if (!data?.length) throw refused({ code: '42501', message: 'Nothing was removed.' });
      return true;
    },
  },
};
