import type { Context } from '../context';
import { checkWidgetSpec, outsideSourceOf, sameSource, type OutsideSource } from '../lib/home-widget-designs';

/**
 * The caller's home page: where it differs from their role default, the
 * recent changes to what they follow, and their latest assistant brief.
 * Everything is the caller's own and is reached through the home_* functions.
 */

type Row = Record<string, any>;

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) ? value.map((item) => String(item)) : null;
}

export interface HomeWidgetRow {
  id: string;
  widget: string;
  size: 'S' | 'M' | 'L';
  scope: string | null;
  /** For a widget of kind custom: the design it draws. */
  design: string | null;
}

/** A stored widget list, keeping only well-formed entries. Null stays null (the default applies). */
export function mapHomeWidgets(value: unknown): HomeWidgetRow[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter((item): item is Row => !!item && typeof item === 'object')
    .map((item) => ({
      id: String(item.id || ''),
      widget: String(item.widget || ''),
      size: (['S', 'M', 'L'].includes(item.size) ? item.size : 'M') as HomeWidgetRow['size'],
      scope: item.scope ? String(item.scope) : null,
      design: item.design ? String(item.design) : null,
    }))
    .filter((item) => item.id && item.widget);
}

export function mapHomeWidgetTemplate(row: Row | null) {
  if (!row?.role_id) return null;
  return {
    roleId: row.role_id,
    roleCode: row.role_code || null,
    roleName: row.role_name || '',
    widgets: mapHomeWidgets(row.widgets),
    updatedAt: row.updated_at || null,
  };
}

export function mapHomeLayout(row: Row | null) {
  return {
    clientId: row?.client_id || null,
    canSave: row?.can_save === true,
    hiddenModules: stringList(row?.hidden_modules),
    pinnedPlaces: stringList(row?.pinned_places),
    widgets: mapHomeWidgets(row?.widgets),
    template: mapHomeWidgetTemplate(row?.template || null),
    canEditTemplates: row?.can_edit_templates === true,
    updatedAt: row?.updated_at || null,
  };
}

/** The widget list as the database takes it: null resets, anything else is sent as given. */
function widgetsArg(value: unknown): Row[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return [];
  return value.map((item: Row) => ({ id: item.id, widget: item.widget, size: item.size, scope: item.scope || null, design: item.design || null }));
}

export function mapHomeWidgetDesign(row: Row) {
  return {
    id: row.id,
    kind: row.kind || 'MINE',
    code: row.code || null,
    name: row.name || '',
    description: row.description || null,
    spec: row.spec || {},
    allowedSources: Array.isArray(row.allowed_sources) ? row.allowed_sources : [],
    allowedAt: row.allowed_at || null,
    homeSize: row.home_size || null,
    canEdit: row.can_edit === true,
    updatedAt: row.updated_at || null,
  };
}

/**
 * Saves one design after checking its shape. The say-so sent is kept only for what the design reads,
 * so a person cannot allow one site and have the design read another.
 */
export async function saveHomeWidgetDesign(
  supabase: Context['supabase'],
  input: { id?: string | null; name: string; description?: string | null; spec: unknown; allowedSources?: unknown; asTemplate?: boolean | null; homeSize?: string | null },
) {
  const { spec, problems } = checkWidgetSpec(input.spec);
  if (!spec) throw new Error(`The widget design is not valid: ${problems.join('; ')}`);
  const needed = outsideSourceOf(spec);
  let allowed: OutsideSource[] | null = null;
  if (Array.isArray(input.allowedSources)) {
    allowed = (input.allowedSources as OutsideSource[]).filter((item) => sameSource(item, needed));
  }
  const { data, error } = await supabase.rpc('home_widget_design_save', {
    p_id: input.id || null,
    p_name: input.name,
    p_description: input.description ?? null,
    p_spec: spec,
    p_allowed_sources: allowed,
    p_as_template: input.asTemplate === true,
    p_home_size: input.homeSize && ['S', 'M', 'L'].includes(input.homeSize) ? input.homeSize : null,
  });
  if (error) throw error;
  return mapHomeWidgetDesign(data as Row);
}

function failure(error: unknown, fallback: string) {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
  return [{ field: null, message: message || fallback, code: 'SAVE_FAILED' }];
}

export function mapHomeActivity(row: Row) {
  return {
    id: row.id,
    kind: row.kind || '',
    subjectType: row.subject_type || '',
    subjectId: row.subject_id || null,
    subjectCode: row.subject_code || null,
    summary: row.summary || '',
    occurredAt: row.occurred_at,
    followLabel: row.follow_label || '',
    delivery: row.delivery || 'DIGEST',
  };
}

export function mapHomeFollow(row: Row) {
  return {
    id: row.id,
    subjectType: row.subject_type || '',
    subjectId: row.subject_id || null,
    subjectCode: row.subject_code || null,
    label: row.label || '',
    delivery: row.delivery || 'DIGEST',
    domainCode: row.domain_code || null,
    lastSummary: row.last_summary || null,
    lastAt: row.last_at || null,
  };
}

export function mapHomeBrief(row: Row | null) {
  return {
    available: row?.available === true,
    enabled: row?.enabled === true,
    preset: row?.preset || 'WEEKDAY_MORNING',
    nextDeliveryAt: row?.next_delivery_at || null,
    conversationId: row?.conversation_id || null,
    content: row?.content || null,
    deliveredAt: row?.delivered_at || null,
    followCount: Number(row?.follow_count) || 0,
  };
}

function cleanList(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item).trim()).filter(Boolean))];
}

export const homeResolvers = {
  Query: {
    homeLayout: async (_: unknown, __: unknown, context: Context) => {
      const { data, error } = await context.supabase.rpc('home_layout_get');
      if (error) throw error;
      return mapHomeLayout((data || null) as Row | null);
    },

    homeWidgetTemplates: async (_: unknown, __: unknown, context: Context) => {
      const { data, error } = await context.supabase.rpc('home_widget_templates');
      if (error) throw error;
      return ((data as Row[] | null) || []).map(mapHomeWidgetTemplate).filter(Boolean);
    },

    homeWidgetDesigns: async (_: unknown, __: unknown, context: Context) => {
      const { data, error } = await context.supabase.rpc('home_widget_designs');
      if (error) throw error;
      return ((data as Row[] | null) || []).map(mapHomeWidgetDesign);
    },

    homeActivity: async (_: unknown, args: { days?: number | null; first?: number | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('home_activity', {
        p_days: args.days ?? 14,
        p_limit: args.first ?? 20,
      });
      if (error) throw error;
      return ((data as Row[] | null) || []).map(mapHomeActivity);
    },

    homeFollows: async (_: unknown, __: unknown, context: Context) => {
      const { data, error } = await context.supabase.rpc('home_follows');
      if (error) throw error;
      return ((data as Row[] | null) || []).map(mapHomeFollow);
    },

    homeBrief: async (_: unknown, __: unknown, context: Context) => {
      const { data, error } = await context.supabase.rpc('home_brief');
      if (error) throw error;
      return mapHomeBrief((data || null) as Row | null);
    },
  },

  Mutation: {
    saveHomeWidgets: async (_: unknown, args: { widgets?: Row[] | null }, context: Context) => {
      try {
        const { data, error } = await context.supabase.rpc('home_widgets_save', { p_widgets: widgetsArg(args.widgets) });
        if (error) throw error;
        return { layout: mapHomeLayout(data as Row), errors: [] };
      } catch (error) {
        return { layout: null, errors: failure(error, 'Your home page could not be saved.') };
      }
    },

    saveHomeWidgetTemplate: async (_: unknown, args: { roleId: string; widgets?: Row[] | null }, context: Context) => {
      try {
        const { data, error } = await context.supabase.rpc('home_widget_template_save', {
          p_role_id: args.roleId,
          p_widgets: widgetsArg(args.widgets),
        });
        if (error) throw error;
        return { template: mapHomeWidgetTemplate(data as Row), errors: [] };
      } catch (error) {
        return { template: null, errors: failure(error, 'The template could not be saved.') };
      }
    },

    saveHomeWidgetDesign: async (_: unknown, args: { input: Row }, context: Context) => {
      try {
        const design = await saveHomeWidgetDesign(context.supabase, args.input as any);
        return { design, errors: [] };
      } catch (error) {
        return { design: null, errors: failure(error, 'The widget could not be saved.') };
      }
    },

    deleteHomeWidgetDesign: async (_: unknown, args: { id: string }, context: Context) => {
      try {
        const { error } = await context.supabase.rpc('home_widget_design_delete', { p_id: args.id });
        if (error) throw error;
        return { success: true, errors: [] };
      } catch (error) {
        return { success: false, errors: failure(error, 'The widget could not be deleted.') };
      }
    },

    saveHomeLayout: async (_: unknown, args: { input: Row }, context: Context) => {
      try {
        const { data, error } = await context.supabase.rpc('home_layout_save', {
          p_hidden_modules: cleanList(args.input?.hiddenModules),
          p_pinned_places: cleanList(args.input?.pinnedPlaces),
        });
        if (error) throw error;
        return { layout: mapHomeLayout(data as Row), errors: [] };
      } catch (error) {
        const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
        return { layout: null, errors: [{ field: null, message: message || 'Your home page could not be saved.', code: 'SAVE_FAILED' }] };
      }
    },
  },
};
