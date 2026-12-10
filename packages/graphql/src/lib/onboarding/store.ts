/**
 * Onboarding on file (docs/ONBOARDING.md): the catalog a flow is drawn from, the records picked, and the
 * write that makes the plan.
 *
 * A write makes the records with the caller's client, so row security holds: master_entities rows, then
 * every value in one golden_master.write_values call, then the links, then the fund's books through
 * accounting_set_coverage. If any step fails, the records it made are deleted (their values and links
 * go with them), so a failed onboarding leaves nothing half made.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { STANDARD_BASES } from '../accounting/standard-setup';
import { loadEntityStates } from '../fund-surface';
import { writeGoldenValues, type GoldenListItem } from '../golden-write';
import { sharedOrClientFilter } from '../input-guards';
import { requiredParentRules, type RelationshipTypeLike } from '../required-parents';
import { FLOWS, flowDomains, flowLinkCodes, flowWithSteps, type ClientStep, type FlowKey } from './flows';
import {
  defaultTemplateCode, planOnboarding, type CatalogDomain, type CatalogField, type CatalogTemplate,
  type OnboardingCatalog, type OnboardingInput, type OnboardingPlan, type OnFile, type RecordInput,
} from './plan';

const NUMERIC_TYPES = new Set(['NUMBER', 'DECIMAL', 'CURRENCY', 'INTEGER', 'PERCENTAGE', 'PERCENT', 'FLOAT']);

const fail = (error: { message: string; code?: string }) => Object.assign(new Error(error.message), { code: error.code });

async function rows<T>(query: PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw fail(error);
  return (data || []) as T[];
}

/** The catalog a flow is drawn from: each entity type's templates and fields, and the links it must have. */
export async function loadOnboardingCatalog(supabase: SupabaseClient, flowKey: FlowKey, clientId: string | null): Promise<OnboardingCatalog> {
  const steps = await loadClientSteps(supabase, flowKey, clientId);
  const flow = flowWithSteps(FLOWS[flowKey], steps);
  const domains = flowDomains(flow);
  const scope = sharedOrClientFilter(clientId);
  const [domainRows, templates, relationshipRows] = await Promise.all([
    rows<{ domain_code: string; domain_name: string; client_id: string | null }>(supabase.schema('metadata_register').from('domain_types')
      .select('domain_code, domain_name, client_id').in('domain_code', domains).eq('is_active', true).or(scope)),
    rows<{ id: string; template_code: string; template_name: string; domain_code: string; client_id: string | null; is_active: boolean | null }>(supabase.schema('metadata_register').from('domain_templates')
      .select('id, template_code, template_name, domain_code, client_id, is_active').in('domain_code', domains).or(scope)),
    rows<RelationshipTypeLike & { relationship_name: string | null }>(supabase.schema('metadata_register').from('relationship_types')
      .select('relationship_code, relationship_name, parent_domain_code, child_domain_code, is_required, required_unless_attribute_code')
      .eq('is_active', true).or(scope)),
  ]);
  const active = templates.filter((row) => row.is_active !== false);
  const templateIds = active.map((row) => row.id);
  const [assignments, sections] = templateIds.length ? await Promise.all([
    rows<{ template_id: string; is_required: boolean | null; display_order: number | null; display_label: string | null; section_id: string | null; attribute_register: Record<string, unknown> }>(
      supabase.schema('metadata_register').from('template_attribute_assignments')
        .select('template_id, is_required, display_order, display_label, section_id, attribute_register!inner(attribute_code, attribute_name, data_type, description, display_section, is_derived, is_editable, is_visible)')
        .in('template_id', templateIds),
    ),
    rows<{ id: string; section_name: string; display_order: number | null }>(supabase.schema('metadata_register').from('template_sections')
      .select('id, section_name, display_order').in('template_id', templateIds)),
  ]) : [[], []];
  const sectionName = new Map(sections.map((row) => [row.id, row.section_name]));
  const fieldsOf = new Map<string, CatalogField[]>();
  for (const row of assignments) {
    const attribute = row.attribute_register as { attribute_code: string; attribute_name: string; data_type: string | null; description: string | null; display_section: string | null; is_derived: boolean | null; is_editable: boolean | null; is_visible: boolean | null };
    // Worked-out and read-only fields are not typed in.
    if (attribute.is_derived || attribute.is_editable === false || attribute.is_visible === false) continue;
    fieldsOf.set(row.template_id, [...(fieldsOf.get(row.template_id) || []), {
      code: attribute.attribute_code,
      name: row.display_label || attribute.attribute_name,
      dataType: String(attribute.data_type || 'STRING').toUpperCase(),
      required: Boolean(row.is_required),
      section: (row.section_id && sectionName.get(row.section_id)) || attribute.display_section || null,
      order: row.display_order ?? 0,
      description: attribute.description,
    }]);
  }
  const out: Record<string, CatalogDomain> = {};
  for (const domain of domains) {
    const named = domainRows.filter((row) => row.domain_code === domain).sort((a, b) => Number(Boolean(b.client_id)) - Number(Boolean(a.client_id)))[0];
    if (!named) continue;
    const list: CatalogTemplate[] = active.filter((row) => row.domain_code === domain)
      .map((row) => ({ code: row.template_code, name: row.template_name, fields: (fieldsOf.get(row.id) || []).sort((a, b) => a.order - b.order), own: Boolean(row.client_id) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    out[domain] = {
      domain, name: named.domain_name, templates: list, defaultTemplate: defaultTemplateCode(domain, list),
      requiredParents: requiredParentRules(relationshipRows, domain),
    };
  }
  const linkCodes = new Set(flowLinkCodes(flow));
  const relationships: Record<string, string> = {};
  for (const row of relationshipRows) if (linkCodes.has(row.relationship_code)) relationships[row.relationship_code] = row.relationship_name || row.relationship_code;
  return { flow: flowKey, domains: out, relationships, steps, bases: flow.books ? STANDARD_BASES.map(({ code, label, engineReady }) => ({ code, label, engineReady })) : [] };
}

interface StepRow {
  step_key: string; action: string; under_key: string | null; label: string | null; help: string | null; domain_code: string | null;
  relationship_code: string | null; record_end: string | null; is_many: boolean | null; is_optional: boolean | null;
  fields: string[] | null; needs: string[] | null; default_name: string | null; display_order: number | null;
}

/** The client's own steps for a flow (metadata_register.client_onboarding_steps). With no client, none. */
export async function loadClientSteps(supabase: SupabaseClient, flowKey: FlowKey, clientId: string | null): Promise<ClientStep[]> {
  if (!clientId) return [];
  const found = await rows<StepRow>(supabase.schema('metadata_register').from('client_onboarding_steps')
    .select('step_key, action, under_key, label, help, domain_code, relationship_code, record_end, is_many, is_optional, fields, needs, default_name, display_order')
    .eq('client_id', clientId).eq('flow_key', flowKey).eq('is_active', true));
  return found.map((row) => ({
    stepKey: row.step_key,
    action: (['ADD', 'FIELDS', 'HIDE'].includes(row.action) ? row.action : 'FIELDS') as ClientStep['action'],
    underKey: row.under_key || null,
    label: row.label, help: row.help, domain: row.domain_code, relationship: row.relationship_code,
    recordEnd: row.record_end === 'PARENT' || row.record_end === 'CHILD' ? row.record_end : null,
    many: row.is_many !== false, optional: row.is_optional !== false,
    fields: row.fields || [], needs: row.needs || [], defaultName: row.default_name, order: row.display_order ?? 100,
  }));
}

/** Every record picked in an input. */
function pickedIds(input: RecordInput | null | undefined, out: string[] = []): string[] {
  if (!input) return out;
  if (input.existingId) out.push(String(input.existingId));
  for (const list of Object.values(input.children || {})) for (const row of list || []) pickedIds(row, out);
  return out;
}

async function recordsOnFile(supabase: SupabaseClient, ids: string[]): Promise<Map<string, OnFile>> {
  const unique = [...new Set(ids)].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!unique.length) return new Map();
  const found = await loadEntityStates(supabase, unique);
  return new Map(found.filter((row) => row.is_active !== false).map((row) => [row.id, { id: row.id, name: row.entity_name || row.entity_code, code: row.entity_code, domain: row.domain_code || '' }]));
}

export interface OnboardingView { catalog: OnboardingCatalog; plan: OnboardingPlan }

/**
 * Check an onboarding: plan it against the catalog and the records picked. A code given that is already
 * on file is refused at Create (the client's codes are unique); a code made from the name takes the next
 * free number there.
 */
export async function previewOnboarding(supabase: SupabaseClient, flowKey: FlowKey, input: OnboardingInput, options: { clientId: string | null; today: string }): Promise<OnboardingView> {
  const catalog = await loadOnboardingCatalog(supabase, flowKey, options.clientId);
  const existing = await recordsOnFile(supabase, pickedIds(input.root));
  return { catalog, plan: planOnboarding(flowKey, input, { catalog, existing, takenCodes: new Set(), today: options.today }) };
}

export interface OnboardingResult {
  plan: OnboardingPlan;
  created: Array<{ ref: string; id: string; domain: string; code: string; name: string }>;
}

/** Make an onboarding: plan it again, and write it only if nothing is missing. */
export async function createOnboarding(
  supabase: SupabaseClient,
  flowKey: FlowKey,
  input: OnboardingInput,
  options: { clientId: string; userId: string | null; today: string },
): Promise<OnboardingResult> {
  const { plan } = await previewOnboarding(supabase, flowKey, input, options);
  if (plan.blocking.length) throw new Error(`Not created: ${plan.blocking[0]}`);
  const created: OnboardingResult['created'] = [];
  try {
    await writePlan(supabase, plan, created, options);
  } catch (error) {
    // Undo what was made: deleting a record takes its values and links with it.
    // Someone who may create but not delete records gets them switched off instead.
    const ids = created.map((row) => row.id).reverse();
    if (ids.length) {
      const { data } = await supabase.from('master_entities').delete().in('id', ids).select('id');
      const gone = new Set(((data || []) as Array<{ id: string }>).map((row) => row.id));
      const left = ids.filter((id) => !gone.has(id));
      if (left.length) await supabase.from('master_entities').update({ is_active: false }).in('id', left);
    }
    throw error;
  }
  return { plan, created };
}

async function writePlan(supabase: SupabaseClient, plan: OnboardingPlan, created: OnboardingResult['created'], options: { clientId: string; userId: string | null }) {
  const made = plan.records.filter((row) => row.isNew);
  const codes = [...new Set(made.flatMap((row) => row.fields.map((field) => field.code)))];
  const [templates, attributes, sources] = await Promise.all([
    rows<{ id: string; template_code: string; client_id: string | null }>(supabase.schema('metadata_register').from('domain_templates')
      .select('id, template_code, client_id').in('template_code', [...new Set(made.map((row) => row.template).filter(Boolean) as string[])]).or(sharedOrClientFilter(options.clientId))),
    codes.length ? rows<{ id: string; attribute_code: string; data_type: string | null }>(supabase.from('attribute_register').select('id, attribute_code, data_type').in('attribute_code', codes)) : Promise.resolve([]),
    rows<{ id: string }>(supabase.schema('entity_instances').from('source_registry').select('id').eq('source_code', 'MANUAL').limit(1)),
  ]);
  const sourceId = sources[0]?.id;
  if (!sourceId) throw new Error('The MANUAL source is not set up, so the values cannot be written.');
  const templateId = (code: string | null) => {
    const matches = templates.filter((row) => row.template_code === code);
    return (matches.find((row) => row.client_id) || matches[0])?.id || null;
  };
  const defs = new Map(attributes.map((row) => [row.attribute_code, { id: row.id, type: String(row.data_type || '').toUpperCase() }]));
  const ids = new Map<string, string>();
  for (const record of plan.records) if (!record.isNew && record.id) ids.set(record.ref, record.id);

  for (const record of made) {
    // A code made from the name takes the next free number; a code given must be free.
    let id: string | null = null;
    let code = record.code || record.domain;
    for (let attempt = 1; !id; attempt += 1) {
      code = record.codeGiven || attempt === 1 ? record.code || record.domain : `${record.code}-${attempt}`;
      const { data, error } = await supabase.from('master_entities').insert({
        entity_code: code, entity_name: record.name, domain_code: record.domain, template_id: templateId(record.template),
        description: record.description || `${plan.title} (onboarding)`, client_id: options.clientId, created_by: options.userId,
      }).select('id').single();
      const taken = Boolean(error && (error.code === '23505' || /duplicate key/.test(error.message || '')));
      if (taken && !record.codeGiven && attempt < 20) continue;
      if (taken) throw new Error(`${record.label} ${record.name}: a record with the code ${code} is already on file; give another code.`);
      if (error || !data) throw error ? fail(error) : new Error(`${record.name} could not be created.`);
      id = (data as { id: string }).id;
    }
    ids.set(record.ref, id);
    created.push({ ref: record.ref, id, domain: record.domain, code, name: record.name });
  }

  const items: GoldenListItem[] = [];
  for (const record of made) {
    for (const field of record.fields) {
      const def = defs.get(field.code);
      if (!def) continue;
      const raw = field.value;
      const plain = raw.replace(/,/g, '');
      const value = NUMERIC_TYPES.has(def.type) && Number.isFinite(Number(plain))
        ? { golden_value: plain, golden_value_numeric: Number(plain) }
        : def.type === 'DATE' ? { golden_value: raw.slice(0, 10), golden_value_date: raw.slice(0, 10) }
          : def.type === 'BOOLEAN' ? { golden_value: /^(true|yes)$/i.test(raw) ? 'true' : 'false' }
            : { golden_value: raw };
      items.push({ entityId: ids.get(record.ref)!, attributeId: def.id, sourceId, validFrom: plan.valuesFrom, value });
    }
  }
  if (items.length) await writeGoldenValues(supabase, items);

  for (const link of plan.links) {
    const { error } = await supabase.from('entity_relationships').insert({
      parent_entity_id: ids.get(link.parentRef), child_entity_id: ids.get(link.childRef), relationship_type: link.name, relationship_code: link.code,
      is_primary: true, valid_from: plan.valuesFrom,
    });
    if (error && error.code !== '23505' && !/duplicate key/.test(error.message || '')) throw fail(error);
  }

  // The books are the root's: the new fund.
  const fund = plan.records[0]?.isNew ? plan.records[0] : null;
  for (const book of plan.books) {
    if (!fund) break;
    const { error } = await supabase.rpc('accounting_set_coverage', {
      p_book_id: ids.get(fund.ref), p_basis_code: book.basis, p_mode: book.mode, p_starts_on: book.startsOn, p_position_id: null, p_note: `Set up with ${plan.title}`,
    });
    if (error) throw fail(error);
  }
}

// ---------------------------------------------------------------------------------------------------
// Read off the page (read_surface)

/** Whether a record could be picked in one of the flows: the New records page covers it. */
export async function coversOnboarding(supabase: SupabaseClient, entityId: string): Promise<boolean> {
  const [row] = await loadEntityStates(supabase, [entityId]);
  if (!row) return false;
  return Object.values(FLOWS).some((flow) => flowDomains(flow).includes(row.domain_code || ''));
}

/** Every flow's catalog for the record's client, as the page's tabs show them before anything is checked. */
export async function readOnboardingViews(supabase: SupabaseClient, entityId: string | null) {
  const [row] = entityId ? await loadEntityStates(supabase, [entityId]) : [];
  const clientId = row?.client_id || null;
  const keys = Object.keys(FLOWS) as FlowKey[];
  const catalogs = await Promise.all(keys.map((key) => loadOnboardingCatalog(supabase, key, clientId)));
  return Object.fromEntries(keys.map((key, index) => [key, { catalog: catalogs[index], plan: null }])) as Record<FlowKey, { catalog: OnboardingCatalog; plan: null }>;
}
