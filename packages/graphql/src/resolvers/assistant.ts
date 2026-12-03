import { GraphQLError } from 'graphql';
import { briefConfig, hasPersona, personaIn, type BriefConfig, type BriefConfigRows } from '../lib/brief-config';
import { resolveFocus, type FocusRow } from '../lib/brief-focus';
import { BRIEF_WINDOWS } from '../lib/brief-personas';
import type { Context } from '../context';

/**
 * What one person wants the assistant to monitor, and when they want a summary.
 * The tables are reached only through the assistant_* functions. The worker
 * delivers the notes.
 */

type Row = Record<string, any>;

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

function messageOf(error: unknown): string {
  return error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
}

// ops.assistant_client refuses a session that sees two clients: follows and the brief are kept per client.
const MANY_CLIENTS = /can see more than one client/i;
export const CLIENT_NOT_CHOSEN =
  'You belong to more than one client and have not chosen one to work in, so follows and your brief are off. Choose one in the notice at the top of the page, or under Client in your user menu.';

/** A read's failure, with the two-clients refusal said plainly and coded CLIENT_NOT_CHOSEN. */
export function readFailure(error: unknown): unknown {
  return MANY_CLIENTS.test(messageOf(error)) ? new GraphQLError(CLIENT_NOT_CHOSEN, { extensions: { code: 'CLIENT_NOT_CHOSEN' } }) : error;
}

function failure(error: unknown, code: string, field: string | null = null): MutationError {
  const raw = messageOf(error);
  if (MANY_CLIENTS.test(raw) || raw === CLIENT_NOT_CHOSEN) return { field: null, message: CLIENT_NOT_CHOSEN, code: 'CLIENT_NOT_CHOSEN' };
  const duplicate = /already follow|duplicate key|23505/i.test(raw);
  return {
    field: duplicate ? 'subject' : field,
    message: duplicate ? 'You already follow that.' : raw || 'The request failed.',
    code: duplicate ? 'DUPLICATE' : code,
  };
}

/** The caller's client's personas and focus areas (brief-config.ts). */
async function loadBriefConfig(context: Context): Promise<BriefConfig> {
  const { data, error } = await context.supabase.rpc('assistant_brief_config');
  if (error) {
    // Until 20261201180000 is applied the function is missing, and every client has the shipped set.
    if (error.code === 'PGRST202' || error.code === '42883') return briefConfig(null);
    throw readFailure(error);
  }
  return briefConfig((data || null) as BriefConfigRows | null);
}

export function mapSettings(row: Row | null, config: BriefConfig = briefConfig(null)) {
  return {
    enabled: row?.is_enabled === true,
    preset: row?.preset || 'WEEKDAY_MORNING',
    timezone: row?.timezone || 'UTC',
    morningHour: row?.morning_hour ?? 7,
    nextDeliveryAt: row?.next_delivery_at || null,
    followCount: Number(row?.follow_count) || 0,
    briefPersona: personaIn(config, row?.brief_persona).code,
    briefPersonaSource: row?.brief_persona_source || 'DEFAULT',
    briefPersonaRole: row?.brief_persona_role || null,
    briefWindowDays: typeof row?.brief_window_days === 'number' ? row.brief_window_days : null,
  };
}

/** The caller's focus areas: their persona's, overlaid with their own rows. */
async function briefFocusFor(context: Context, rows?: unknown, loaded?: BriefConfig) {
  const [settings, config] = await Promise.all([context.supabase.rpc('assistant_settings_get'), loaded ? Promise.resolve(loaded) : loadBriefConfig(context)]);
  if (settings.error) throw readFailure(settings.error);
  let saved = rows;
  if (saved === undefined) {
    const listed = await context.supabase.rpc('assistant_brief_focus_list');
    if (listed.error) throw readFailure(listed.error);
    saved = listed.data;
  }
  const persona = personaIn(config, (settings.data as Row | null)?.brief_persona);
  const own = (Array.isArray(saved) ? saved : []) as FocusRow[];
  const fromPersona = new Set(persona.focus.map((item) => item.area));
  // Every area the client has is listed, so the page can turn on one the persona leaves off.
  const resolved = resolveFocus(persona.focus, own, config.focusAreas);
  const rest = Object.keys(config.focusAreas)
    .filter((code) => !resolved.some((choice) => choice.area.code === code))
    .map((code) => ({ areaCode: code, enabled: false, pinned: false, minChangePct: null, minChangePoints: null }));
  const all = [...resolved, ...resolveFocus([], rest, config.focusAreas)];
  return all.map((choice) => ({
    code: choice.area.code,
    name: choice.area.name,
    description: choice.area.description,
    enabled: choice.enabled,
    pinned: choice.pinned,
    minChangePct: Number(choice.minChangePct),
    minChangePoints: Number(choice.minChangePoints),
    defaultMinChangePct: choice.area.minChangePct,
    defaultMinChangePoints: choice.area.minChangePoints,
    surfaceTabs: choice.area.surfaceTabs,
    sections: choice.area.sections,
    fromPersona: fromPersona.has(choice.area.code),
  }));
}

export function mapFollow(row: Row) {
  return {
    id: row.id,
    subjectType: row.subject_type || '',
    subjectId: row.subject_id || null,
    subjectCode: row.subject_code || null,
    label: row.label || '',
    delivery: row.delivery || 'DIGEST',
    includeChildren: row.include_children === true,
    createdAt: row.created_at || null,
  };
}

export const assistantResolvers = {
  Query: {
    assistantSettings: async (_: unknown, __: unknown, context: Context) => {
      const [{ data, error }, config] = await Promise.all([context.supabase.rpc('assistant_settings_get'), loadBriefConfig(context)]);
      if (error) throw readFailure(error);
      return mapSettings((data || null) as Row | null, config);
    },

    briefFocus: async (_: unknown, __: unknown, context: Context) => briefFocusFor(context),

    briefPersonas: async (_: unknown, __: unknown, context: Context) => {
      const config = await loadBriefConfig(context);
      return config.personas.map((persona) => ({
        code: persona.code,
        name: persona.name,
        audience: persona.audience,
        description: persona.description,
        windowDays: persona.windowDays,
        origin: config.personaOrigin[persona.code] || 'SHIPPED',
      }));
    },

    assistantFollows: async (_: unknown, __: unknown, context: Context) => {
      const { data, error } = await context.supabase.rpc('assistant_follows_list');
      if (error) throw readFailure(error);
      return ((data as Row[] | null) || []).map(mapFollow);
    },
  },

  Mutation: {
    saveAssistantSettings: async (_: unknown, args: { input: Row }, context: Context) => {
      const input = args.input;
      try {
        const hour = input.morningHour ?? 7;
        if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
          return { settings: null, errors: [{ field: 'morningHour', message: 'The morning hour must be between 0 and 23.', code: 'VALIDATION' }] };
        }
        const [{ data, error }, config] = await Promise.all([
          context.supabase.rpc('assistant_settings_save', {
            p_enabled: input.enabled === true,
            p_preset: String(input.preset || ''),
            p_timezone: String(input.timezone || ''),
            p_morning_hour: hour,
          }),
          loadBriefConfig(context),
        ]);
        if (error) throw readFailure(error);
        return { settings: mapSettings(data as Row, config), errors: [] };
      } catch (error) {
        return { settings: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    saveBriefPersona: async (_: unknown, args: { persona?: string | null; windowDays?: number | null }, context: Context) => {
      const persona = args.persona ? String(args.persona).trim().toUpperCase() : null;
      let config: BriefConfig;
      try {
        config = await loadBriefConfig(context);
      } catch (error) {
        return { settings: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
      if (persona && !hasPersona(config, persona)) {
        return { settings: null, errors: [{ field: 'persona', message: 'That is not a brief persona.', code: 'VALIDATION' }] };
      }
      const windowDays = args.windowDays ?? null;
      if (windowDays !== null && !(BRIEF_WINDOWS as readonly number[]).includes(windowDays)) {
        return { settings: null, errors: [{ field: 'windowDays', message: 'A brief looks back 1, 7 or 30 days.', code: 'VALIDATION' }] };
      }
      try {
        const { data, error } = await context.supabase.rpc('assistant_brief_persona_save', { p_persona: persona, p_window_days: windowDays });
        if (error) throw readFailure(error);
        return { settings: mapSettings(data as Row, config), errors: [] };
      } catch (error) {
        return { settings: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    saveBriefFocus: async (_: unknown, args: { areas: Row[] }, context: Context) => {
      const areas = Array.isArray(args.areas) ? args.areas : [];
      let config: BriefConfig;
      try {
        config = await loadBriefConfig(context);
      } catch (error) {
        return { areas: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
      const known = config.focusAreas;
      for (const area of areas) {
        if (!known[String(area.code)]) return { areas: null, errors: [{ field: 'code', message: `${area.code} is not a focus area.`, code: 'VALIDATION' }] };
        for (const key of ['minChangePct', 'minChangePoints']) {
          const value = area[key];
          if (value !== null && value !== undefined && !(Number.isFinite(value) && value >= 0 && value <= 100)) {
            return { areas: null, errors: [{ field: key, message: 'A threshold is between 0 and 100.', code: 'VALIDATION' }] };
          }
        }
      }
      try {
        const rows = areas.map((area) => ({
          areaCode: String(area.code),
          enabled: area.enabled === true,
          pinned: area.pinned === true,
          // A threshold equal to the area's own is not stored, so a later change to the default reaches it.
          minChangePct: area.minChangePct === known[String(area.code)].minChangePct ? null : area.minChangePct ?? null,
          minChangePoints: area.minChangePoints === known[String(area.code)].minChangePoints ? null : area.minChangePoints ?? null,
        }));
        const { data, error } = await context.supabase.rpc('assistant_brief_focus_save', { p_areas: rows });
        if (error) throw readFailure(error);
        return { areas: await briefFocusFor(context, data, config), errors: [] };
      } catch (error) {
        return { areas: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    saveAssistantFollow: async (_: unknown, args: { input: Row }, context: Context) => {
      const input = args.input;
      try {
        const { data, error } = await context.supabase.rpc('assistant_follow_save', {
          p_subject_type: String(input.subjectType || ''),
          p_subject_id: input.subjectId || null,
          p_subject_code: input.subjectCode || null,
          p_delivery: String(input.delivery || 'DIGEST'),
        });
        if (error) throw readFailure(error);
        return { follow: mapFollow(data as Row), errors: [] };
      } catch (error) {
        return { follow: null, errors: [failure(error, 'SAVE_FAILED', 'subject')] };
      }
    },

    setAssistantFollowChildren: async (_: unknown, args: { id: string; includeChildren: boolean }, context: Context) => {
      try {
        const { data, error } = await context.supabase.rpc('assistant_follow_children', { p_id: args.id, p_include: args.includeChildren === true });
        if (error) throw readFailure(error);
        return { follow: mapFollow(data as Row), errors: [] };
      } catch (error) {
        return { follow: null, errors: [failure(error, 'SAVE_FAILED', 'includeChildren')] };
      }
    },

    deleteAssistantFollow: async (_: unknown, args: { id: string }, context: Context) => {
      const { data, error } = await context.supabase.rpc('assistant_follow_delete', { p_id: args.id });
      if (error) return { success: false, errors: [failure(error, 'DELETE_FAILED')] };
      if (data !== true) return { success: false, errors: [{ field: 'id', message: 'That follow was not found.', code: 'NOT_FOUND' }] };
      return { success: true, errors: [] };
    },

    deliverAssistantBrief: async (_: unknown, __: unknown, context: Context) => {
      const { error } = await context.supabase.rpc('assistant_brief_now');
      if (error) return { success: false, errors: [failure(error, 'QUEUE_FAILED')] };
      return { success: true, errors: [] };
    },
  },
};
