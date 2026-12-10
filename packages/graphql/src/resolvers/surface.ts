import { Context } from '../context';
import { activeSurfaceClientId } from './schema-scope';
import { isMissingFunction } from '../lib/missing-function';
import {
  mergeClientComponents,
  panelKeyForSlot,
  preferClientScope,
} from '../lib/surface-composition/client-scope';
import { asTabs, buildCatalogPayload, type ComponentOverlay, type PriorCatalog } from '../lib/surface-composition/catalog-payload';
import {
  ApplicabilityRules,
  CatalogComponent,
  CatalogExperience,
  CatalogSlot,
  CatalogVariant,
  mergeFacts,
  normalizeFacts,
  withShapeFacts,
  resolveSurfaceComposition,
  resolveHandoffs,
  type CatalogHandoff,
  describeRules,
  SurfaceFact,
} from '../lib/surface-composition/resolve';

interface SurfaceRow {
  id: string;
  surface_code: string;
  surface_name: string;
  domain_code: string;
  description: string | null;
  is_active: boolean;
  is_primary?: boolean;
  client_id?: string | null;
}

interface ExperienceRow {
  id: string;
  experience_code: string;
  experience_name: string;
  description: string | null;
  is_baseline: boolean;
  qualification_priority: number;
  display_order: number;
  applicability_rules: ApplicabilityRules | null;
}

interface SlotRow {
  id: string;
  slot_code: string;
  slot_name: string;
  description: string | null;
  display_order: number;
  optionality: 'always' | 'when_qualified';
}

interface VariantRow {
  id: string;
  slot_id: string;
  variant_code: string;
  variant_name: string;
  description: string | null;
  qualification_priority: number;
}

interface RequirementRow {
  variant_id: string;
  experience_id: string;
}

interface ComponentRow {
  id: string;
  slot_id: string;
  variant_id: string | null;
  experience_id: string | null;
  component_code: string;
  component_name: string;
  description: string | null;
  display_order: number;
  client_id?: string | null;
  panel_key?: string | null;
  is_active?: boolean;
}

interface ProfileRow {
  id: string;
  profile_code: string;
  profile_name: string;
  description: string | null;
  template_code: string | null;
  facts: unknown;
  display_order: number;
}

interface HandoffRow {
  id: string;
  handoff_code: string;
  handoff_name: string;
  target_surface_code: string;
  qualification_priority: number;
  applicability_rules: ApplicabilityRules | null;
}

interface LoadedCatalog {
  surface: SurfaceRow;
  handoffs: HandoffRow[];
  experiences: ExperienceRow[];
  slots: SlotRow[];
  variants: VariantRow[];
  requirements: RequirementRow[];
  components: ComponentRow[];
  profiles: ProfileRow[];
}

function mapSurface(row: SurfaceRow) {
  return {
    id: row.id,
    surfaceCode: row.surface_code,
    surfaceName: row.surface_name,
    domainCode: row.domain_code,
    description: row.description,
    isActive: row.is_active,
    isPrimary: row.is_primary === true,
    clientId: row.client_id ?? null,
  };
}

function scopedSurface<T extends SurfaceRow>(rows: T[], clientId: string | null): T | null {
  return preferClientScope(
    rows.map((row) => ({ ...row, code: row.surface_code, clientId: row.client_id ?? null })),
    clientId,
  )[0] ?? null;
}

async function loadCatalog(context: Context, surfaceCode: string): Promise<LoadedCatalog | null> {
  const clientId = await activeSurfaceClientId(context);
  const { data: surfaces, error: surfaceError } = await context.supabase
    .from('surface_definitions')
    .select('*')
    .eq('surface_code', surfaceCode)
    .eq('is_active', true);
  if (surfaceError) throw new Error(`Failed to load surface: ${surfaceError.message}`);
  const surface = scopedSurface((surfaces || []) as SurfaceRow[], clientId);
  if (!surface) return null;

  const [experiences, slots, components, profiles, handoffs] = await Promise.all([
    context.supabase
      .from('surface_experiences')
      .select('*')
      .eq('surface_id', surface.id)
      .eq('is_active', true)
      .order('display_order'),
    context.supabase
      .from('surface_page_slots')
      .select('*')
      .eq('surface_id', surface.id)
      .order('display_order'),
    context.supabase
      .from('surface_components')
      .select('*')
      .eq('surface_id', surface.id)
      .eq('is_active', true)
      .order('display_order'),
    context.supabase
      .from('surface_sample_profiles')
      .select('*')
      .eq('surface_id', surface.id)
      .order('display_order'),
    context.supabase
      .from('surface_handoffs')
      .select('id, handoff_code, handoff_name, target_surface_code, qualification_priority, applicability_rules')
      .eq('surface_id', surface.id)
      .eq('is_active', true),
  ]);
  // A database without the handoffs table (migration 20261127230000 not applied) hands nothing off.
  const handoffRows = handoffs.error ? [] : (handoffs.data || []) as HandoffRow[];

  for (const result of [experiences, slots, components, profiles]) {
    if (result.error) throw new Error(`Failed to load surface catalog: ${result.error.message}`);
  }

  const slotIds = (slots.data || []).map((slot: SlotRow) => slot.id);
  let variants: VariantRow[] = [];
  let requirements: RequirementRow[] = [];
  if (slotIds.length > 0) {
    const variantResult = await context.supabase
      .from('surface_page_variants')
      .select('*')
      .in('slot_id', slotIds)
      .eq('is_active', true);
    if (variantResult.error) throw new Error(`Failed to load page variants: ${variantResult.error.message}`);
    variants = variantResult.data || [];
    const variantIds = variants.map((variant) => variant.id);
    if (variantIds.length > 0) {
      const requirementResult = await context.supabase
        .from('surface_variant_requirements')
        .select('variant_id, experience_id')
        .in('variant_id', variantIds);
      if (requirementResult.error) throw new Error(`Failed to load variant requirements: ${requirementResult.error.message}`);
      requirements = requirementResult.data || [];
    }
  }

  const componentRows = mergeClientComponents(
    ((components.data || []) as ComponentRow[]).map((row) => ({
      ...row,
      code: row.component_code,
      clientId: row.client_id ?? null,
    })),
    clientId,
  );

  return {
    surface,
    handoffs: handoffRows,
    experiences: experiences.data || [],
    slots: slots.data || [],
    variants,
    requirements,
    components: componentRows,
    profiles: profiles.data || [],
  };
}

function toEngineHandoffs(catalog: LoadedCatalog): CatalogHandoff[] {
  return catalog.handoffs.map((row) => ({
    id: row.id,
    code: row.handoff_code,
    name: row.handoff_name,
    targetSurfaceCode: row.target_surface_code,
    priority: row.qualification_priority,
    rules: row.applicability_rules ?? {},
  }));
}

/**
 * The handoffs of a composed surface as the caller's client sees it (its own copy of the surface
 * when it has one). Empty when the surface or the handoffs table is missing.
 */
export async function surfaceHandoffs(context: Context, surfaceCode: string): Promise<CatalogHandoff[]> {
  const catalog = await loadCatalog(context, surfaceCode);
  return catalog ? toEngineHandoffs(catalog) : [];
}

function toEngineCatalog(catalog: LoadedCatalog) {
  const requirementsByVariant = new Map<string, string[]>();
  for (const requirement of catalog.requirements) {
    const list = requirementsByVariant.get(requirement.variant_id) ?? [];
    list.push(requirement.experience_id);
    requirementsByVariant.set(requirement.variant_id, list);
  }

  const experiences: CatalogExperience[] = catalog.experiences.map((row) => ({
    id: row.id,
    code: row.experience_code,
    name: row.experience_name,
    isBaseline: row.is_baseline,
    priority: row.qualification_priority,
    displayOrder: row.display_order,
    rules: row.applicability_rules ?? {},
  }));
  const slots: CatalogSlot[] = catalog.slots.map((row) => ({
    id: row.id,
    code: row.slot_code,
    name: row.slot_name,
    displayOrder: row.display_order,
    optionality: row.optionality,
  }));
  const variants: CatalogVariant[] = catalog.variants.map((row) => ({
    id: row.id,
    slotId: row.slot_id,
    code: row.variant_code,
    name: row.variant_name,
    priority: row.qualification_priority,
    requiredExperienceIds: requirementsByVariant.get(row.id) ?? [],
  }));
  const components: CatalogComponent[] = catalog.components.map((row) => ({
    id: row.id,
    code: row.component_code,
    name: row.component_name,
    slotId: row.slot_id,
    variantId: row.variant_id,
    experienceId: row.experience_id,
    displayOrder: row.display_order,
  }));
  return { experiences, slots, variants, components };
}

function attributeValue(raw: unknown): string | number | boolean | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') return raw;
  if (typeof raw === 'object' && raw && 'value' in raw) {
    const value = (raw as { value: unknown }).value;
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    return String(value);
  }
  return String(raw);
}

/**
 * What a record holds, as facts its surface rules can test (public.shape_facts: a fund's strategy
 * count, a deal's position count). Kept by the database until anything it read changes. A database
 * without the function yet answers with none.
 */
async function loadShapeFacts(context: Context, entityId: string, domainCode: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await context.supabase.rpc('shape_facts', { p_entity_id: entityId, p_domain_code: domainCode });
  if (error) {
    if (isMissingFunction(error)) return null;
    throw new Error(`Failed to work out what the record holds: ${error.message}`);
  }
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
}

async function loadEntityFacts(
  context: Context,
  entityId?: string | null,
  entityCode?: string | null,
): Promise<{ name: string; domainCode: string; templateCode: string | null; facts: ReturnType<typeof normalizeFacts> } | null> {
  if (!entityId && !entityCode) return null;
  let query = context.supabase
    .from('entity_master')
    .select('entity_id, entity_code, entity_name, domain_code, template_id, attributes, parent_relationships, child_relationships');
  query = entityId ? query.eq('entity_id', entityId) : query.eq('entity_code', entityCode as string);
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(`Failed to load entity: ${error.message}`);
  if (!data) return null;

  // The template and what the record holds do not depend on each other: read them together.
  const [templateRead, shape] = await Promise.all([
    data.template_id
      ? context.supabase.from('domain_templates').select('template_code').eq('id', data.template_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    loadShapeFacts(context, data.entity_id, data.domain_code),
  ]);
  if (templateRead.error) throw new Error(`Failed to load template: ${templateRead.error.message}`);
  const templateCode: string | null = (templateRead.data as { template_code?: string } | null)?.template_code ?? null;

  const attributes: Record<string, string | number | boolean> = {};
  const sourceAttributes = data.attributes && typeof data.attributes === 'object' ? data.attributes as Record<string, unknown> : {};
  for (const [code, raw] of Object.entries(sourceAttributes)) {
    const value = attributeValue(raw);
    if (value !== null) attributes[code] = value;
  }

  const relationships = new Set<string>();
  const parents = Array.isArray(data.parent_relationships) ? data.parent_relationships : [];
  const children = Array.isArray(data.child_relationships) ? data.child_relationships : [];
  for (const relationship of [...parents, ...children]) {
    if (!relationship || typeof relationship !== 'object') continue;
    const record = relationship as { relationship_type?: string; relationship_code?: string };
    // Rules name a relationship by its code (FUND_CLO_TRANSACTION). Older rows carry only a
    // type, which is kept so a rule written against it still matches.
    if (record.relationship_code) relationships.add(record.relationship_code);
    if (record.relationship_type) relationships.add(record.relationship_type);
  }

  const facts = withShapeFacts(normalizeFacts({ attributes, relationships: [...relationships] }, templateCode), shape);
  const name = data.entity_name || data.entity_code;
  if (name && facts.map.ENTITY_NAME == null) {
    facts.map.ENTITY_NAME = name;
    facts.labeled.push({ key: 'ENTITY_NAME', value: String(name), source: 'ATTRIBUTE' });
  }

  return {
    name,
    domainCode: data.domain_code,
    templateCode,
    facts,
  };
}

function presentResolution(
  catalog: LoadedCatalog,
  subjectName: string,
  subjectKind: 'PROFILE' | 'ENTITY',
  templateCode: string | null,
  labeled: SurfaceFact[],
  map: Record<string, string | number | boolean | null>,
  note: string | null,
) {
  const resolved = resolveSurfaceComposition(toEngineCatalog(catalog), map);
  const handoff = resolveHandoffs(toEngineHandoffs(catalog), map);
  const componentById = new Map(catalog.components.map((row) => [row.id, row]));
  const slotCodeById = new Map(catalog.slots.map((slot) => [slot.id, slot.slot_code]));
  const components = resolved.components.map((component) => {
    const row = componentById.get(component.componentId);
    return {
      componentCode: component.code,
      componentName: component.name,
      pageName: component.pageName,
      experienceName: component.experienceName,
      status: component.status,
      ruleTrace: component.ruleTrace,
      clientId: row?.client_id ?? null,
      panelKey: row?.panel_key ?? null,
      slotCode: row ? slotCodeById.get(row.slot_id) ?? '' : '',
    };
  });
  const panelBySlot = panelKeyForSlot(components);
  return {
    surfaceCode: catalog.surface.surface_code,
    surfaceName: catalog.surface.surface_name,
    domainCode: catalog.surface.domain_code,
    subjectName,
    subjectKind,
    templateCode,
    note,
    facts: labeled,
    mountSurfaceCode: handoff.winner?.targetSurfaceCode ?? null,
    handoffs: handoff.handoffs,
    experiences: resolved.experiences.map((experience) => ({
      experienceCode: experience.code,
      experienceName: experience.name,
      status: experience.status,
      ruleTrace: experience.ruleTrace,
    })),
    pages: resolved.pages.map((page) => ({
      slotCode: page.slotCode,
      slotName: page.slotName,
      optionality: page.optionality,
      status: page.status,
      variantCode: page.variantCode,
      variantName: page.variantName,
      decision: page.decision,
      panelKey: panelBySlot.get(page.slotCode) ?? null,
    })),
    components: components.map((component) => ({
      componentCode: component.componentCode,
      componentName: component.componentName,
      pageName: component.pageName,
      experienceName: component.experienceName,
      status: component.status,
      ruleTrace: component.ruleTrace,
      clientId: component.clientId,
      panelKey: component.panelKey,
    })),
  };
}

async function resolveForSurface(
  context: Context,
  args: { surfaceCode: string; profileCode?: string | null; entityId?: string | null; entityCode?: string | null; facts?: unknown },
) {
  // The surface's catalog and the record's facts do not depend on each other: read them together.
  const forEntity = Boolean(args.entityId || args.entityCode);
  const [catalog, entity] = await Promise.all([
    loadCatalog(context, args.surfaceCode),
    forEntity ? loadEntityFacts(context, args.entityId, args.entityCode) : Promise.resolve(null),
  ]);
  if (!catalog) return null;

  const overlay = args.facts ? normalizeFacts(args.facts) : null;
  if (forEntity) {
    if (!entity) throw new Error(`No entity found for ${args.entityCode || args.entityId}.`);
    const facts = overlay ? mergeFacts(entity.facts, overlay) : entity.facts;
    const notes = [
      entity.domainCode === catalog.surface.domain_code
        ? null
        : `This entity is a ${entity.domainCode} record. The ${catalog.surface.surface_name} expects ${catalog.surface.domain_code}. The facts were still evaluated.`,
      typeSwapNote(entity.facts.map, facts.map),
    ].filter((note): note is string => Boolean(note));
    return presentResolution(
      catalog,
      entity.name,
      'ENTITY',
      effectiveTemplate(facts.map, entity.templateCode),
      facts.labeled,
      facts.map,
      notes.length > 0 ? notes.join(' ') : null,
    );
  }

  const profile = args.profileCode
    ? catalog.profiles.find((candidate) => candidate.profile_code === args.profileCode) ?? null
    : catalog.profiles[0] ?? null;
  if (!profile && !overlay) return null;

  const base = normalizeFacts(profile?.facts ?? {}, profile?.template_code ?? null);
  const facts = overlay ? mergeFacts(base, overlay) : base;
  return presentResolution(
    catalog,
    profile?.profile_name ?? 'Ad hoc profile',
    'PROFILE',
    effectiveTemplate(facts.map, profile?.template_code ?? null),
    facts.labeled,
    facts.map,
    typeSwapNote(base.map, facts.map),
  );
}

function effectiveTemplate(
  facts: Record<string, string | number | boolean | null>,
  fallback: string | null,
): string | null {
  return typeof facts.TEMPLATE_CODE === 'string' ? facts.TEMPLATE_CODE : fallback;
}

function typeSwapNote(
  before: Record<string, string | number | boolean | null>,
  after: Record<string, string | number | boolean | null>,
): string | null {
  const from = before.FUND_STRUCTURE;
  const to = after.FUND_STRUCTURE;
  if (!from || !to || String(from) === String(to)) return null;
  return `Fund type swapped from ${from} to ${to}. The same sample fund is resolved again under the new type.`;
}

async function readComponentMemory(context: Context, surfaceId: string, surfaceClientId: string | null) {
  const { data: components, error } = await context.supabase
    .from('surface_components')
    .select('component_code, component_name, description, display_order, client_id, panel_key, is_active, slot_id, variant_id, experience_id')
    .eq('surface_id', surfaceId);
  if (error) throw new Error(`Failed to read components: ${error.message}`);
  const rows = (components || []) as ComponentRow[];
  const { data: slotRows, error: slotError } = await context.supabase
    .from('surface_page_slots')
    .select('id, slot_code, description')
    .eq('surface_id', surfaceId);
  if (slotError) throw new Error(`Failed to read components: ${slotError.message}`);
  const slotIds = ((slotRows || []) as Array<{ id: string }>).map((row) => row.id);
  const experienceIds = [...new Set(rows.map((row) => row.experience_id).filter((id): id is string => Boolean(id)))];
  const [slots, variants, experiences] = await Promise.all([
    Promise.resolve({ data: slotRows || [], error: null }),
    slotIds.length
      ? context.supabase.from('surface_page_variants').select('id, slot_id, variant_code, variant_name, description').in('slot_id', slotIds)
      : Promise.resolve({ data: [], error: null }),
    experienceIds.length
      ? context.supabase.from('surface_experiences').select('id, experience_code').in('id', experienceIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  for (const result of [slots, variants, experiences]) {
    if (result.error) throw new Error(`Failed to read components: ${result.error.message}`);
  }
  const slotCode = new Map((slots.data || []).map((row: { id: string; slot_code: string }) => [row.id, row.slot_code]));
  const variantCode = new Map((variants.data || []).map((row: { id: string; variant_code: string }) => [row.id, row.variant_code]));
  const experienceCode = new Map((experiences.data || []).map((row: { id: string; experience_code: string }) => [row.id, row.experience_code]));
  const prior = {
    slotDescriptions: new Map<string, string | null>(
      (slots.data || []).map((row: { slot_code: string; description: string | null }) => [row.slot_code, row.description]),
    ),
    variants: new Map<string, { name: string; description: string | null }>(),
    components: new Map<string, { name: string; description: string | null; displayOrder: number }>(),
  } satisfies PriorCatalog;
  for (const row of (variants.data || []) as Array<{ slot_id: string; variant_code: string; variant_name: string; description: string | null }>) {
    const code = slotCode.get(row.slot_id);
    if (code) prior.variants.set(`${code}/${row.variant_code}`, { name: row.variant_name, description: row.description });
  }
  const panelByCode = new Map<string, string | null>();
  const overlays: ComponentOverlay[] = [];
  for (const row of rows) {
    const code = slotCode.get(row.slot_id);
    if (!code) continue;
    const ownsRow = !row.client_id || row.client_id === surfaceClientId;
    if (ownsRow) {
      panelByCode.set(row.component_code, row.panel_key ?? null);
      if (!panelByCode.has(code)) panelByCode.set(code, row.panel_key ?? null);
      prior.components.set(row.component_code, {
        name: row.component_name,
        description: row.description,
        displayOrder: row.display_order,
      });
      continue;
    }
    overlays.push({
      clientId: row.client_id as string,
      componentCode: row.component_code,
      componentName: row.component_name,
      description: row.description,
      displayOrder: row.display_order,
      panelKey: row.panel_key ?? null,
      isActive: row.is_active !== false,
      slotCode: code,
      variantCode: row.variant_id ? variantCode.get(row.variant_id) ?? null : null,
      experienceCode: row.experience_id ? experienceCode.get(row.experience_id) ?? null : null,
    });
  }
  return { panelByCode, overlays, prior };
}

/** Replaces the surface's tabs. The database writes the whole catalog in one transaction. */
async function saveSurfaceTabs(context: Context, surfaceCode: string, rawTabs: unknown) {
  const tabs = asTabs(rawTabs);
  const clientId = await activeSurfaceClientId(context);
  const { data: surfaces, error: surfaceError } = await context.supabase
    .from('surface_definitions')
    .select('*')
    .eq('surface_code', surfaceCode)
    .eq('is_active', true);
  if (surfaceError) throw new Error(`Failed to load surface: ${surfaceError.message}`);
  const surface = scopedSurface((surfaces || []) as SurfaceRow[], clientId);
  if (!surface) throw new Error(`No surface named ${surfaceCode}.`);

  const memory = await readComponentMemory(context, surface.id, surface.client_id ?? null);
  const catalog = buildCatalogPayload(tabs, {
    surfaceClientId: surface.client_id ?? null,
    panelByCode: memory.panelByCode,
    overlays: memory.overlays,
    prior: memory.prior,
  });

  const { error } = await context.supabase.rpc('save_surface_catalog', {
    p_surface_id: surface.id,
    p_catalog: catalog,
  });
  if (error) throw new Error(`Failed to save the surface: ${error.message}`);
}

export const surfaceResolvers = {
  Query: {
    surfaces: async (_: unknown, __: unknown, context: Context) => {
      const clientId = await activeSurfaceClientId(context);
      const { data, error } = await context.supabase
        .from('surface_definitions')
        .select('*')
        .eq('is_active', true)
        .order('surface_name');
      if (error) throw new Error(`Failed to list surfaces: ${error.message}`);
      return preferClientScope(
        ((data || []) as SurfaceRow[]).map((row) => ({
          ...row,
          code: row.surface_code,
          clientId: row.client_id ?? null,
        })),
        clientId,
      ).map(mapSurface);
    },

    surfaceCatalog: async (_: unknown, args: { surfaceCode: string }, context: Context) => {
      const catalog = await loadCatalog(context, args.surfaceCode);
      if (!catalog) return null;
      const experienceCodeById = new Map(catalog.experiences.map((row) => [row.id, row.experience_code]));
      const slotCodeById = new Map(catalog.slots.map((row) => [row.id, row.slot_code]));
      const variantCodeById = new Map(catalog.variants.map((row) => [row.id, row.variant_code]));
      const requirementsByVariant = new Map<string, string[]>();
      for (const requirement of catalog.requirements) {
        const code = experienceCodeById.get(requirement.experience_id);
        if (!code) continue;
        const list = requirementsByVariant.get(requirement.variant_id) ?? [];
        list.push(code);
        requirementsByVariant.set(requirement.variant_id, list);
      }

      return {
        surface: mapSurface(catalog.surface),
        experiences: catalog.experiences.map((row) => ({
          id: row.id,
          experienceCode: row.experience_code,
          experienceName: row.experience_name,
          description: row.description,
          isBaseline: row.is_baseline,
          qualificationPriority: row.qualification_priority,
          displayOrder: row.display_order,
          applicabilityRules: row.applicability_rules ?? {},
          ruleSummary: describeRules(row.applicability_rules, row.is_baseline),
        })),
        slots: catalog.slots.map((slot) => ({
          id: slot.id,
          slotCode: slot.slot_code,
          slotName: slot.slot_name,
          description: slot.description,
          displayOrder: slot.display_order,
          optionality: slot.optionality,
          variants: catalog.variants
            .filter((variant) => variant.slot_id === slot.id)
            .sort((left, right) => left.qualification_priority - right.qualification_priority || left.variant_code.localeCompare(right.variant_code))
            .map((variant) => ({
              id: variant.id,
              variantCode: variant.variant_code,
              variantName: variant.variant_name,
              description: variant.description,
              qualificationPriority: variant.qualification_priority,
              requiredExperienceCodes: requirementsByVariant.get(variant.id) ?? [],
            })),
        })),
        components: catalog.components.map((component) => ({
          id: component.id,
          componentCode: component.component_code,
          componentName: component.component_name,
          description: component.description,
          slotCode: slotCodeById.get(component.slot_id) ?? null,
          variantCode: component.variant_id ? variantCodeById.get(component.variant_id) ?? null : null,
          experienceCode: component.experience_id ? experienceCodeById.get(component.experience_id) ?? null : null,
          displayOrder: component.display_order,
          clientId: component.client_id ?? null,
          panelKey: component.panel_key ?? null,
        })),
        sampleProfiles: catalog.profiles.map((profile) => ({
          id: profile.id,
          profileCode: profile.profile_code,
          profileName: profile.profile_name,
          description: profile.description,
          templateCode: profile.template_code,
          facts: profile.facts ?? {},
        })),
      };
    },

    resolveSurface: async (
      _: unknown,
      args: { surfaceCode: string; profileCode?: string | null; entityId?: string | null; entityCode?: string | null; facts?: unknown },
      context: Context,
    ) => resolveForSurface(context, args),

    entitySurface: async (
      _: unknown,
      args: { entityId?: string | null; entityCode?: string | null },
      context: Context,
    ) => {
      const entity = await loadEntityFacts(context, args.entityId, args.entityCode);
      if (!entity) return null;
      const clientId = await activeSurfaceClientId(context);
      const { data: surfaces, error } = await context.supabase
        .from('surface_definitions')
        .select('surface_code, client_id')
        .eq('domain_code', entity.domainCode)
        .eq('is_active', true)
        .eq('is_primary', true)
        .order('surface_code');
      if (error) throw new Error(`Failed to find surface: ${error.message}`);
      const surface = preferClientScope(
        (surfaces || []).map((row: { surface_code: string; client_id: string | null }) => ({
          code: row.surface_code,
          clientId: row.client_id ?? null,
        })),
        clientId,
      )[0];
      if (!surface) return null;
      return resolveForSurface(context, {
        surfaceCode: surface.code,
        entityId: args.entityId,
        entityCode: args.entityId ? null : args.entityCode,
      });
    },
  },

  Mutation: {
    saveSurfaceCatalog: async (
      _: unknown,
      args: { surfaceCode: string; tabs: unknown },
      context: Context,
    ) => {
      await saveSurfaceTabs(context, args.surfaceCode, args.tabs);
      return surfaceResolvers.Query.surfaceCatalog(_, { surfaceCode: args.surfaceCode }, context);
    },
  },
};
