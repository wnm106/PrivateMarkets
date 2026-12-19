/**
 * The assistant designs home widgets from a description (docs/HOME_WIDGETS.md, "Widgets you design").
 *
 * A design is data the app draws (packages/graphql/src/lib/home-widget-designs.ts). The assistant reads
 * what the person has, tries a design against the data, and saves it. Saving is a write: the chat holds
 * it for the person to confirm, and the confirmation card names any connector or website the widget
 * will read. Confirming is the person's say-so for that source, and it is recorded on the design.
 */
import { ToolRegistry } from '../lib/tool-registry';
import type { ChangeSummary, ToolDefinition } from '../lib/types';
import { runDataQueries, summarizeResultsForLLM } from '@tapestrai/graphql/src/lib/data-query-engine';
import {
  WIDGET_DESIGN_GUIDE,
  checkWidgetSpec,
  describeData,
  outsideSourceOf,
  sourceLabel,
  type WidgetSpec,
} from '@tapestrai/graphql/src/lib/home-widget-designs';
import { mapHomeWidgetDesign, saveHomeWidgetDesign } from '@tapestrai/graphql/src/resolvers/home';

type Row = Record<string, any>;

const DISPLAY_WORDS: Record<WidgetSpec['display'], string> = {
  number: 'One figure',
  list: 'A ranked list',
  bars: 'A bar chart',
  table: 'A table',
  note: 'A note',
  links: 'Headlines with links',
};

function parseDesign(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new Error(`design is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function designsAndHome(supabase: any): Promise<{ designs: ReturnType<typeof mapHomeWidgetDesign>[]; onHome: Map<string, string> }> {
  const [designs, layout] = await Promise.all([supabase.rpc('home_widget_designs'), supabase.rpc('home_layout_get')]);
  if (designs.error) throw designs.error;
  const onHome = new Map<string, string>();
  const list: Row[] = Array.isArray(layout.data?.widgets) ? layout.data.widgets : Array.isArray(layout.data?.template?.widgets) ? layout.data.template.widgets : [];
  for (const item of list) if (item?.widget === 'custom' && item.design) onHome.set(String(item.design), String(item.size));
  return { designs: ((designs.data as Row[] | null) || []).map(mapHomeWidgetDesign), onHome };
}

const listHomeWidgets: ToolDefinition = {
  name: 'list_home_widgets',
  description:
    'The home widgets the person designed, their client\'s widget templates and the built-in templates, each with its id, its design, the outside sources the person allowed it to read and the size it has on their home, plus how a design is written. Call it before designing or changing a home widget. To change one, change only what the person asked and save it with save_home_widget under its id.',
  category: 'home',
  effect: 'read',
  inputSchema: { type: 'object', properties: {} },
  execute: async (_args, supabase) => {
    const { designs, onHome } = await designsAndHome(supabase);
    return {
      guide: WIDGET_DESIGN_GUIDE,
      widgets: designs.map((design) => ({
        id: design.id,
        kind: design.kind,
        name: design.name,
        description: design.description,
        canEdit: design.canEdit,
        onHome: onHome.get(design.id) || null,
        allowedSources: design.allowedSources,
        design: design.spec,
      })),
    };
  },
};

const previewHomeWidget: ToolDefinition = {
  name: 'preview_home_widget',
  description:
    'Checks a home widget design and, for Tapestrai data, runs its query at the person\'s As Of and Known dates and returns the columns and first rows, so the label and value fields can be checked against what comes back. A connector or website is not read here: it is read on the person\'s home only after they allow it. Fix every problem it reports before save_home_widget.',
  category: 'home',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      design: { type: 'string', description: 'JSON string: the widget design (list_home_widgets returns how one is written)' },
      asOfDate: { type: 'string', description: 'YYYY-MM-DD. Defaults to today.' },
      knowledgeDate: { type: 'string', description: 'What had been recorded by then. Defaults to now.' },
    },
    required: ['design'],
  },
  execute: async (args, supabase) => {
    const { spec, problems } = checkWidgetSpec(parseDesign(args.design));
    if (!spec) return { valid: false, problems };
    const out: Row = { valid: true, design: spec, reads: describeData(spec) };
    const outside = outsideSourceOf(spec);
    if (outside) {
      out.outsideSource = sourceLabel(outside);
      out.note = 'Saving it asks the person to allow this source. Their home reads it each time it opens.';
      return out;
    }
    if (spec.data.source !== 'tapestrai') return out;
    const response = await runDataQueries(supabase, [spec.data.query], { asOfDate: args.asOfDate || null, knowledgeDate: args.knowledgeDate || null });
    const result = response.results.widget;
    const summary = summarizeResultsForLLM(response, 10);
    const columns = new Set((result?.columns || []).map((column) => column.name));
    const missing = [spec.data.label, spec.data.value, ...(spec.data.columns || []).map((column) => column.field)].filter(
      (field): field is string => !!field && !columns.has(field),
    );
    if (result?.error) out.problems = [result.error];
    else if (missing.length) out.problems = [`The query returns no ${missing.join(', ')}. Columns returned: ${[...columns].join(', ') || 'none'}.`];
    else if (!result || result.rows.length === 0) out.problems = ['The query returns no rows at these dates. Check the codes and filters, or say so to the person.'];
    out.result = summary.widget ?? summary;
    if (response.warnings.length) out.warnings = response.warnings;
    return out;
  },
};

function sizeArg(value: unknown): 'S' | 'M' | 'L' | null {
  return value === 'S' || value === 'M' || value === 'L' ? value : null;
}

async function reviewSave(args: Record<string, any>, supabase: any): Promise<ChangeSummary> {
  const { spec, problems } = checkWidgetSpec(parseDesign(args.design));
  if (!spec) throw new Error(`The design is not valid: ${problems.join('; ')}`);
  const facts = [
    { label: 'Shows', value: `${DISPLAY_WORDS[spec.display]}${spec.subtitle ? `: ${spec.subtitle}` : ''}` },
    { label: 'Looks', value: `${spec.accent} accent, ${spec.style}` },
    { label: 'Reads', value: describeData(spec) },
  ];
  let changing: Row | null = null;
  if (args.id) {
    const { designs } = await designsAndHome(supabase);
    changing = designs.find((design) => design.id === args.id) || null;
    if (!changing) throw new Error('There is no widget with that id. list_home_widgets lists them.');
    if (!changing.canEdit || changing.kind === 'SHARED_TEMPLATE') throw new Error('That widget is a template the person cannot change. Save a copy: leave id out.');
  }
  const size = sizeArg(args.homeSize);
  if (size) facts.push({ label: 'Home', value: `Added to your home at size ${size} the next time it opens` });
  if (args.asTemplate) facts.push({ label: 'Template', value: 'Saved as a widget template for everyone in this client' });
  const warnings: string[] = [];
  const outside = outsideSourceOf(spec);
  if (outside) {
    const covered = (changing?.allowedSources || []).some((item: Row) => sourceLabel(item as any) === sourceLabel(outside));
    warnings.push(
      covered
        ? `It keeps reading ${sourceLabel(outside)}, which you allowed before.`
        : `Confirming allows this widget to read ${sourceLabel(outside)} each time your home opens. What it shows comes from outside Tapestrai and is not as of your As Of date.`,
    );
  }
  return { title: changing ? `Change the widget "${changing.name}"` : `Create the widget "${String(args.name || spec.title)}"`, items: [{ heading: String(args.name || spec.title), facts }], warnings };
}

const saveHomeWidget: ToolDefinition = {
  name: 'save_home_widget',
  description:
    'Saves a home widget design: a new one (leave id out) or a change to one of the person\'s own (its id from list_home_widgets). A template is changed by saving a copy. homeSize S, M or L puts a new widget on their home; leave it out when changing one already there. The person confirms the save; if the widget reads a connector or a website, confirming allows it. Try the design with preview_home_widget first.',
  category: 'home',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The widget to change. Leave out to create one.' },
      name: { type: 'string', description: 'What the widget is called in Settings > Widgets, up to 60 characters. Defaults to its title.' },
      description: { type: 'string', description: 'One sentence on what it shows' },
      design: { type: 'string', description: 'JSON string: the whole design, as list_home_widgets describes' },
      homeSize: { type: 'string', enum: ['S', 'M', 'L'], description: 'Put it on the person\'s home at this size' },
      asTemplate: { type: 'boolean', description: 'Save a new widget as a template for everyone in the client (needs role management)' },
    },
    required: ['design'],
  },
  review: reviewSave,
  execute: async (args, supabase) => {
    const { spec, problems } = checkWidgetSpec(parseDesign(args.design));
    if (!spec) throw new Error(`The design is not valid: ${problems.join('; ')}`);
    const outside = outsideSourceOf(spec);
    const design = await saveHomeWidgetDesign(supabase, {
      id: args.id || null,
      name: String(args.name || spec.title).slice(0, 60),
      description: args.description || null,
      spec,
      // The person confirmed this call, and the card named the source: that is their say-so.
      allowedSources: outside ? [outside] : null,
      asTemplate: args.asTemplate === true && !args.id,
      homeSize: args.asTemplate ? null : sizeArg(args.homeSize),
    });
    return {
      widget: { id: design.id, name: design.name, kind: design.kind, homeSize: design.homeSize },
      next: design.homeSize ? 'It is added to the person\'s home the next time Home opens.' : 'Saved. Settings > Widgets lists it.',
    };
  },
};

const removeHomeWidget: ToolDefinition = {
  name: 'remove_home_widget',
  description:
    'Deletes one of the person\'s own home widgets (or a client template, for someone who manages roles), by its id from list_home_widgets. Their home stops showing it. The person confirms it first.',
  category: 'home',
  effect: 'write',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  review: async (args, supabase) => {
    const { designs } = await designsAndHome(supabase);
    const design = designs.find((item) => item.id === args.id);
    if (!design || !design.canEdit) throw new Error('There is no widget of the person\'s with that id.');
    return { title: `Delete the widget "${design.name}"`, items: [{ heading: design.name, facts: [{ label: 'Reads', value: describeData(design.spec as WidgetSpec) }] }] };
  },
  execute: async (args, supabase) => {
    const { error } = await supabase.rpc('home_widget_design_delete', { p_id: args.id });
    if (error) throw error;
    return { deleted: true };
  },
};

export function registerHomeWidgetTools(registry: ToolRegistry): void {
  registry.registerTool(listHomeWidgets);
  registry.registerTool(previewHomeWidget);
  registry.registerTool(saveHomeWidget);
  registry.registerTool(removeHomeWidget);
}
