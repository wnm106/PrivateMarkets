import { Context } from '../context';
import {
  SECTION_KINDS,
  SECTION_KIND_INFO,
  checkExperience,
  experienceCodeFrom,
  experienceRow,
  type ExperienceProblem,
} from '../lib/experience-spec';
import { resolveSchemaClientId, withClientNames } from './schema-scope';

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

function mapSection(raw: any) {
  return {
    key: String(raw?.key || ''),
    title: String(raw?.title || raw?.key || 'Section'),
    kind: String(raw?.kind || 'FORM'),
    placement: String(raw?.placement || 'CANVAS'),
    domainCode: raw?.domainCode ?? null,
    relationshipCode: raw?.relationshipCode ?? null,
    direction: raw?.direction ?? null,
    columns: asArray<string>(raw?.columns).map((code) => String(code)),
    dashboardCode: raw?.dashboardCode ?? null,
    templateCode: raw?.templateCode ?? null,
  };
}

function mapPipeline(raw: any) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    stageAttribute: String(raw.stageAttribute || ''),
    stages: asArray<any>(raw.stages).map((stage) => ({
      code: String(stage?.code || ''),
      label: String(stage?.label || stage?.code || ''),
    })).filter((stage) => stage.code),
    cardAttributes: asArray<string>(raw.cardAttributes).map((code) => String(code)),
  };
}

function mapExperience(row: any) {
  return {
    id: row.id,
    experienceCode: row.experience_code,
    experienceName: row.experience_name,
    description: row.description,
    anchorDomainCode: row.anchor_domain_code,
    sections: asArray(row.sections).map(mapSection).filter((section) => section.key),
    pipeline: mapPipeline(row.pipeline),
    isDefault: row.is_default === true,
    isActive: row.is_active !== false,
    clientId: row.client_id ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

const problem = (item: ExperienceProblem, code = 'VALIDATION_ERROR') => ({ field: item.field, message: item.message, code });
const failure = (message: string, code = 'DATABASE_ERROR', field = 'general') => ({ field, message, code });

/** A database refusal, in words a designer can act on. */
function saveError(error: { code?: string; message: string }) {
  if (error.code === '42501') {
    return failure(/client/i.test(error.message)
      ? error.message
      : 'You cannot save this experience. Shared experiences are saved by tenant administrators; a client\'s are saved by its people with permission to change the data model.', 'FORBIDDEN');
  }
  if (error.code === '23505') return failure('Another experience is already the default for this entity type. Clear its default first.', 'CONFLICT', 'isDefault');
  if (error.code === '23503') return failure(error.message, 'VALIDATION_ERROR', 'anchorDomainCode');
  return failure(error.message);
}

/** Clears the other default of the same entity type and client, so this one can take its place. */
async function releaseDefault(context: Context, anchorDomainCode: string, clientId: string | null, exceptId: string | null) {
  let query = context.supabase
    .from('record_experiences')
    .update({ is_default: false })
    .eq('anchor_domain_code', anchorDomainCode)
    .eq('is_default', true);
  query = clientId ? query.eq('client_id', clientId) : query.is('client_id', null);
  if (exceptId) query = query.neq('id', exceptId);
  const { error } = await query;
  if (error) throw error;
}

async function withName(context: Context, row: any) {
  const [named] = await withClientNames(context, [mapExperience(row)]);
  return named;
}

export const experienceResolvers = {
  Query: {
    recordExperiences: async (
      _: unknown,
      args: { anchorDomainCode?: string; isActive?: boolean },
      context: Context,
    ) => {
      const { supabase } = context;
      let query = supabase.from('record_experiences').select('*').order('experience_name');
      if (args.anchorDomainCode) query = query.eq('anchor_domain_code', args.anchorDomainCode);
      if (args.isActive !== undefined) query = query.eq('is_active', args.isActive);
      const { data, error } = await query;
      if (error) throw new Error(`Failed to fetch record experiences: ${error.message}`);
      return withClientNames(context, (data || []).map(mapExperience));
    },

    recordExperience: async (
      _: unknown,
      args: { experienceCode: string },
      context: Context,
    ) => {
      const { data, error } = await context.supabase
        .from('record_experiences')
        .select('*')
        .eq('experience_code', args.experienceCode)
        .maybeSingle();
      if (error) throw new Error(`Failed to fetch record experience: ${error.message}`);
      return data ? withName(context, data) : null;
    },

    experienceSectionKinds: () => SECTION_KINDS.map((kind) => ({ kind, ...SECTION_KIND_INFO[kind] })),

    checkRecordExperience: async (_: unknown, args: { input: unknown }, context: Context) => {
      const { problems } = await checkExperience(context.supabase, args.input);
      return { valid: problems.length === 0, problems: problems.map((item) => problem(item)) };
    },
  },

  Mutation: {
    createRecordExperience: async (_: unknown, args: { input: any }, context: Context) => {
      const { spec, problems } = await checkExperience(context.supabase, args.input);
      if (problems.length) return { experience: null, errors: problems.map((item) => problem(item)) };
      let clientId: string | null;
      try {
        clientId = await resolveSchemaClientId(context, args.input?.clientId, { required: false });
      } catch (error) {
        return { experience: null, errors: [failure(error instanceof Error ? error.message : String(error), 'FORBIDDEN', 'clientId')] };
      }

      const { data: codes, error: codeError } = await context.supabase.from('record_experiences').select('experience_code');
      if (codeError) return { experience: null, errors: [saveError(codeError)] };
      const taken = new Set((codes || []).map((row: any) => row.experience_code));
      try {
        if (spec.isDefault) await releaseDefault(context, spec.anchorDomainCode, clientId, null);
      } catch (error: any) {
        return { experience: null, errors: [saveError(error)] };
      }
      // A code another client holds is not visible here; take the next one if the insert collides.
      for (let attempt = 0; attempt < 3; attempt++) {
        const experienceCode = experienceCodeFrom(spec.experienceName, taken);
        const { data, error } = await context.supabase
          .from('record_experiences')
          .insert({ ...experienceRow(spec), experience_code: experienceCode, client_id: clientId })
          .select('*')
          .single();
        if (!error) return { experience: await withName(context, data), errors: [] };
        if (error.code === '23505' && /experience_code/.test(error.message)) {
          taken.add(experienceCode);
          continue;
        }
        return { experience: null, errors: [saveError(error)] };
      }
      return { experience: null, errors: [failure('Could not choose a code for this experience. Rename it and save again.', 'CONFLICT', 'experienceName')] };
    },

    updateRecordExperience: async (_: unknown, args: { id: string; input: any }, context: Context) => {
      const { data: current, error: readError } = await context.supabase
        .from('record_experiences')
        .select('id, client_id')
        .eq('id', args.id)
        .maybeSingle();
      if (readError) return { experience: null, errors: [saveError(readError)] };
      if (!current) return { experience: null, errors: [failure('That experience does not exist or is not visible to you.', 'NOT_FOUND', 'id')] };

      const { spec, problems } = await checkExperience(context.supabase, args.input);
      if (problems.length) return { experience: null, errors: problems.map((item) => problem(item)) };
      try {
        if (spec.isDefault) await releaseDefault(context, spec.anchorDomainCode, current.client_id ?? null, current.id);
      } catch (error: any) {
        return { experience: null, errors: [saveError(error)] };
      }
      // The client an experience belongs to is fixed when it is created.
      const { data, error } = await context.supabase
        .from('record_experiences')
        .update(experienceRow(spec))
        .eq('id', args.id)
        .select('*');
      if (error) return { experience: null, errors: [saveError(error)] };
      if (!data?.length) return { experience: null, errors: [saveError({ code: '42501', message: '' })] };
      return { experience: await withName(context, data[0]), errors: [] };
    },

    deleteRecordExperience: async (_: unknown, args: { id: string }, context: Context) => {
      const { data, error } = await context.supabase.from('record_experiences').delete().eq('id', args.id).select('id');
      if (error) return { success: false, errors: [saveError(error)] };
      if (!data?.length) return { success: false, errors: [saveError({ code: '42501', message: '' })] };
      return { success: true, errors: [] };
    },
  },
};
