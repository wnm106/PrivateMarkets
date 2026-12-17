/**
 * Onboarding on file (docs/ONBOARDING.md): the catalog a flow is drawn from, the records picked, and the
 * write that makes the plan.
 *
 * A write makes the records with the caller's client, so row security holds: master_entities rows, then
 * every value in one golden_master.write_values call, then the links, then the fund's books through
 * accounting_set_coverage. If any step fails, the records it made are deleted (their values and links
 * go with them), so a failed onboarding leaves nothing half made.
 *
 * Every write is kept as an onboarding run (public.onboarding_runs, runs.ts): a draft saved before
 * anything is made, or the records made with what is left to finish, so the same flow reopens on them.
 * Values on file are read at the user's As Of and Known; values written hold from Values hold from and
 * are known from the moment they are written.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { STANDARD_BASES } from '../accounting/standard-setup';
import { links, loadEntityStates } from '../fund-surface';
import { writeGoldenValues, type GoldenListItem } from '../golden-write';
import { sharedOrClientFilter } from '../input-guards';
import { calendarDay, knowledgeInstant, loadWinningValues } from '../temporal-attributes';
import { requiredParentRules, type RelationshipTypeLike } from '../required-parents';
import { FLOWS, flowDomains, flowLinkCodes, flowWithSteps, type ClientStep, type FlowKey } from './flows';
import {
  defaultTemplateCode, gapCount, planOnboarding, type CatalogDomain, type CatalogField, type CatalogTemplate,
  type OnboardingCatalog, type OnboardingInput, type OnboardingPlan, type OnFile, type PlanGap, type RecordInput,
} from './plan';
import {
  draftTitle, inputWithIds, inputWithValuesOnFile, madeIds, runRecords, statusAfterWrite,
  type OnboardingRun, type RunRecord, type RunStatus,
} from './runs';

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

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

async function recordsOnFile(supabase: SupabaseClient, ids: string[]): Promise<Map<string, OnFile>> {
  const unique = [...new Set(ids)].filter(isUuid);
  if (!unique.length) return new Map();
  const found = await loadEntityStates(supabase, unique);
  return new Map(found.filter((row) => row.is_active !== false).map((row) => [row.id, { id: row.id, name: row.entity_name || row.entity_code, code: row.entity_code, domain: row.domain_code || '' }]));
}

/** The user's As Of and Known: blank is today and the latest known. */
export interface ReadDates { asOf?: string | null; known?: string | null }

/**
 * What the planner needs to fill in the records this onboarding made: each one's template, its values
 * on file and the entity types it is linked to, all read at the user's As Of and Known.
 */
async function madeRecordsOnFile(supabase: SupabaseClient, catalog: OnboardingCatalog, ids: string[], dates: ReadDates) {
  const unique = [...new Set(ids)].filter(isUuid);
  const existing = new Map<string, OnFile>();
  const current = new Map<string, Record<string, string>>();
  const linkedOnFile = new Map<string, string[]>();
  if (!unique.length) return { existing, current, linkedOnFile };
  const asOf = calendarDay(dates.asOf);
  const knowledge = knowledgeInstant(dates.known);
  const entities = await loadEntityStates(supabase, unique);
  const templateIds = [...new Set(entities.map((row) => row.template_id).filter(Boolean) as string[])];
  const templates = templateIds.length
    ? await rows<{ id: string; template_code: string }>(supabase.schema('metadata_register').from('domain_templates').select('id, template_code').in('id', templateIds))
    : [];
  const templateCode = new Map(templates.map((row) => [row.id, row.template_code]));
  for (const row of entities.filter((item) => item.is_active !== false)) {
    existing.set(row.id, { id: row.id, name: row.entity_name || row.entity_code, code: row.entity_code, domain: row.domain_code || '', template: row.template_id ? templateCode.get(row.template_id) || null : null });
  }
  const live = [...existing.keys()];
  if (!live.length) return { existing, current, linkedOnFile };

  // Their values: every field the flow's templates hold, the winning value at As Of and Known.
  const fieldTypes = new Map<string, string>();
  for (const domain of Object.values(catalog.domains)) for (const template of domain.templates) for (const field of template.fields) fieldTypes.set(field.code, field.dataType);
  const codes = [...fieldTypes.keys()];
  const attributes = codes.length ? await rows<{ id: string; attribute_code: string }>(supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', codes)) : [];
  const codeOf = new Map(attributes.map((row) => [row.id, row.attribute_code]));
  const values = await loadWinningValues(supabase as never, live, attributes.map((row) => row.id), asOf, knowledge);
  for (const value of values) {
    const code = codeOf.get(value.attribute_id);
    if (!code) continue;
    const type = (fieldTypes.get(code) || '').toUpperCase();
    const text = type === 'DATE' && value.golden_value_date ? value.golden_value_date.slice(0, 10)
      : value.golden_value_numeric != null && value.golden_value_numeric !== '' && !Number.isNaN(Number(value.golden_value_numeric)) && type !== 'STRING' ? String(Number(value.golden_value_numeric))
        : value.golden_value;
    if (text == null || text === '') continue;
    current.set(value.entity_id, { ...(current.get(value.entity_id) || {}), [code]: text });
  }

  // Their links in force at As Of, as known at Known, of the types the flow writes or the records must have: the other end's entity type.
  const linkCodes = [...new Set([
    ...Object.keys(catalog.relationships),
    ...Object.values(catalog.domains).flatMap((domain) => domain.requiredParents.map((rule) => rule.relationshipCode)),
  ])];
  const inForce = (await Promise.all(linkCodes.flatMap((code) => (['parent_entity_id', 'child_entity_id'] as const).map((column) => links(supabase, code, column, live, asOf, knowledge))))).flat();
  const others = await recordsOnFile(supabase, inForce.flatMap((row) => [row.parent_entity_id, row.child_entity_id]));
  const liveSet = new Set(live);
  for (const row of inForce) {
    for (const [self, other] of [[row.parent_entity_id, row.child_entity_id], [row.child_entity_id, row.parent_entity_id]] as const) {
      if (!liveSet.has(self)) continue;
      const domain = others.get(other)?.domain || existing.get(other)?.domain;
      if (domain) linkedOnFile.set(self, [...(linkedOnFile.get(self) || []), domain]);
    }
  }
  return { existing, current, linkedOnFile };
}

/** Plan an input: the catalog, the records picked, and the records this onboarding made, as on file. */
async function planWithFile(supabase: SupabaseClient, flowKey: FlowKey, input: OnboardingInput, options: { clientId: string | null; today: string } & ReadDates) {
  const catalog = await loadOnboardingCatalog(supabase, flowKey, options.clientId);
  const [picked, made] = await Promise.all([
    recordsOnFile(supabase, pickedIds(input.root)),
    madeRecordsOnFile(supabase, catalog, madeIds(input.root), options),
  ]);
  const existing = new Map([...picked, ...made.existing]);
  const plan = planOnboarding(flowKey, input, { catalog, existing, current: made.current, linkedOnFile: made.linkedOnFile, takenCodes: new Set(), today: options.today });
  return { catalog, plan, current: made.current };
}

export interface OnboardingView { catalog: OnboardingCatalog; plan: OnboardingPlan }

/**
 * Check an onboarding: plan it against the catalog and the records picked. A code given that is already
 * on file is refused at Create (the client's codes are unique); a code made from the name takes the next
 * free number there. Records this onboarding made earlier are checked against their values on file.
 */
export async function previewOnboarding(supabase: SupabaseClient, flowKey: FlowKey, input: OnboardingInput, options: { clientId: string | null; today: string } & ReadDates): Promise<OnboardingView> {
  const { catalog, plan } = await planWithFile(supabase, flowKey, input, options);
  return { catalog, plan };
}

export interface OnboardingResult {
  plan: OnboardingPlan;
  created: Array<{ ref: string; id: string; domain: string; code: string; name: string }>;
  /** The run kept for it: open when something is left to finish. */
  run: OnboardingRun | null;
  /** Set when the records were written but the run could not be kept. */
  runError?: string;
}

/**
 * Make an onboarding, or save what was filled in on one reopened: plan it again, and write it only if
 * nothing blocks. With gaps it writes only when `allowGaps` says so, and the run stays open.
 */
export async function createOnboarding(
  supabase: SupabaseClient,
  flowKey: FlowKey,
  input: OnboardingInput,
  options: { clientId: string; userId: string | null; userName?: string | null; today: string; runId?: string | null; allowGaps?: boolean } & ReadDates,
): Promise<OnboardingResult> {
  const previous = options.runId ? await loadRunRow(supabase, options.runId) : null;
  if (options.runId && !previous) throw new Error('That onboarding is not on file, or you cannot see it.');
  if (previous && previous.flow_key !== flowKey) throw new Error(`That onboarding is a ${previous.flow_key.toLowerCase()} one.`);
  if (previous && (previous.status === 'DONE' || previous.status === 'DISCARDED')) throw new Error('That onboarding is closed: start a new one.');
  const { catalog, plan } = await planWithFile(supabase, flowKey, input, options);
  if (plan.blocking.length) throw new Error(`Not ${previous?.status === 'OPEN' ? 'saved' : 'created'}: ${plan.blocking[0]}`);
  if (plan.gaps.length && !options.allowGaps) throw new Error(`Not created: ${plan.gaps[0].text} Choose Create with gaps to finish it later.`);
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
  // Keep the run: the records made, what is left, and the input that reopens on them.
  const ids = new Map<string, string>([
    ...plan.records.filter((row) => row.edited && row.id).map((row) => [row.ref, row.id!] as [string, string]),
    ...created.map((row) => [row.ref, row.id] as [string, string]),
  ]);
  const kept = inputWithIds(flowKey, catalog, { ...input, valuesFrom: plan.valuesFrom }, ids);
  const records = runRecords(plan, created);
  try {
    const run = await saveRunRow(supabase, {
      id: previous?.id || null, clientId: options.clientId, userId: options.userId, userName: options.userName || null, flow: flowKey,
      status: statusAfterWrite(plan), title: plan.title.replace(/^Finish /, 'New '), input: kept, records, gaps: plan.gaps,
      rootEntityId: records.find((row) => row.ref === plan.records[0]?.ref)?.id || null,
    });
    return { plan, created, run };
  } catch (error) {
    return { plan, created, run: null, runError: `The records were written, but the onboarding could not be kept to finish later: ${(error as Error).message}` };
  }
}

async function writePlan(supabase: SupabaseClient, plan: OnboardingPlan, created: OnboardingResult['created'], options: { clientId: string; userId: string | null }) {
  const made = plan.records.filter((row) => row.isNew);
  const edited = plan.records.filter((row) => row.edited && row.id && row.fields.length);
  const codes = [...new Set([...made, ...edited].flatMap((row) => row.fields.map((field) => field.code)))];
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
  for (const record of [...made, ...edited]) {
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

  const madeRefs = new Set(made.map((row) => row.ref));
  for (const link of plan.links) {
    // Between two records already on file (one this onboarding made earlier), a link in force is not written again.
    if (!madeRefs.has(link.parentRef) && !madeRefs.has(link.childRef)) {
      const parentId = ids.get(link.parentRef)!;
      const found = await links(supabase, link.code, 'parent_entity_id', [parentId], plan.valuesFrom, new Date().toISOString());
      if (found.some((row) => row.child_entity_id === ids.get(link.childRef))) continue;
    }
    const { error } = await supabase.from('entity_relationships').insert({
      parent_entity_id: ids.get(link.parentRef), child_entity_id: ids.get(link.childRef), relationship_type: link.name, relationship_code: link.code,
      is_primary: true, valid_from: plan.valuesFrom,
    });
    if (error && error.code !== '23505' && !/duplicate key/.test(error.message || '')) throw fail(error);
  }

  // The books are the root's: the new fund. A fund reopened already has them.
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

/** Every flow's catalog for the record's client, as the page's tabs show them before anything is checked, and its unfinished onboardings. */
export async function readOnboardingViews(supabase: SupabaseClient, entityId: string | null, dates: ReadDates = {}) {
  const [row] = entityId ? await loadEntityStates(supabase, [entityId]) : [];
  const clientId = row?.client_id || null;
  const keys = Object.keys(FLOWS) as FlowKey[];
  const today = new Date().toISOString().slice(0, 10);
  const [catalogs, runs] = await Promise.all([
    Promise.all(keys.map((key) => loadOnboardingCatalog(supabase, key, clientId))),
    listOnboardingRuns(supabase, { clientId, today, ...dates }).catch(() => null),
  ]);
  return {
    views: Object.fromEntries(keys.map((key, index) => [key, { catalog: catalogs[index], plan: null }])) as Record<FlowKey, { catalog: OnboardingCatalog; plan: null }>,
    unfinished: { runs, today },
  };
}

// ---------------------------------------------------------------------------------------------------
// Onboarding runs: save a draft, finish later (docs/ONBOARDING.md, "Save and finish later")

interface RunRow {
  id: string; client_id: string; flow_key: FlowKey; status: RunStatus; title: string; input: OnboardingInput | null;
  records: RunRecord[] | null; gaps: PlanGap[] | null; gap_count: number | null; root_entity_id: string | null;
  created_by: string | null; created_by_name: string | null; created_at: string; updated_at: string; completed_at: string | null;
}

const RUN_COLUMNS = 'id, client_id, flow_key, status, title, input, records, gaps, gap_count, root_entity_id, created_by, created_by_name, created_at, updated_at, completed_at';

const runOf = (row: RunRow): OnboardingRun => ({
  id: row.id, flow: row.flow_key, status: row.status, title: row.title, input: row.input || { root: {} }, records: row.records || [],
  gaps: row.gaps || [], toFinish: row.gap_count ?? gapCount(row.gaps), rootEntityId: row.root_entity_id,
  createdBy: row.created_by, createdByName: row.created_by_name, createdAt: row.created_at, updatedAt: row.updated_at, completedAt: row.completed_at,
});

async function loadRunRow(supabase: SupabaseClient, runId: string): Promise<RunRow | null> {
  if (!isUuid(runId)) return null;
  const { data, error } = await supabase.from('onboarding_runs').select(RUN_COLUMNS).eq('id', runId).maybeSingle();
  if (error) throw fail(error);
  return (data as RunRow | null) || null;
}

async function saveRunRow(supabase: SupabaseClient, row: {
  id: string | null; clientId: string; userId: string | null; userName: string | null; flow: FlowKey; status: RunStatus; title: string;
  input: OnboardingInput; records: RunRecord[]; gaps: PlanGap[]; rootEntityId: string | null;
}): Promise<OnboardingRun> {
  const now = new Date().toISOString();
  const values = {
    flow_key: row.flow, status: row.status, title: row.title, input: row.input, records: row.records, gaps: row.gaps, gap_count: gapCount(row.gaps),
    root_entity_id: row.rootEntityId, updated_by: row.userId, updated_at: now, completed_at: row.status === 'DONE' ? now : null,
  };
  const query = row.id
    ? supabase.from('onboarding_runs').update(values).eq('id', row.id).select(RUN_COLUMNS).single()
    : supabase.from('onboarding_runs').insert({ ...values, client_id: row.clientId, created_by: row.userId, created_by_name: row.userName }).select(RUN_COLUMNS).single();
  const { data, error } = await query;
  if (error || !data) throw error ? fail(error) : new Error('The onboarding was not kept.');
  return runOf(data as RunRow);
}

/** Keep what is filled in as a draft, new or saved again. Nothing is created and nothing is checked. */
export async function saveOnboardingDraft(
  supabase: SupabaseClient,
  flowKey: FlowKey,
  input: OnboardingInput,
  options: { clientId: string; userId: string | null; userName?: string | null; runId?: string | null },
): Promise<OnboardingRun> {
  const previous = options.runId ? await loadRunRow(supabase, options.runId) : null;
  if (options.runId && !previous) throw new Error('That draft is not on file, or you cannot see it.');
  if (previous && previous.status !== 'DRAFT') throw new Error('Only a draft is saved this way: records made by this onboarding are saved with Save.');
  if (madeIds(input.root).length) throw new Error('A draft holds nothing made yet.');
  return saveRunRow(supabase, {
    id: previous?.id || null, clientId: options.clientId, userId: options.userId, userName: options.userName || null, flow: flowKey,
    status: 'DRAFT', title: draftTitle(flowKey, input), input, records: [], gaps: [], rootEntityId: null,
  });
}

/** Let a draft go. A run that made records is not discarded: its records are on file. */
export async function discardOnboardingDraft(supabase: SupabaseClient, runId: string, userId: string | null): Promise<OnboardingRun> {
  const previous = await loadRunRow(supabase, runId);
  if (!previous) throw new Error('That draft is not on file, or you cannot see it.');
  if (previous.status !== 'DRAFT') throw new Error('Only a draft can be discarded: this onboarding has made records.');
  const { data, error } = await supabase.from('onboarding_runs').update({ status: 'DISCARDED', updated_by: userId, updated_at: new Date().toISOString() })
    .eq('id', runId).select(RUN_COLUMNS).single();
  if (error || !data) throw error ? fail(error) : new Error('The draft was not discarded.');
  return runOf(data as RunRow);
}

/**
 * Open runs with what is left worked out again from their records at the user's As Of and Known, so a
 * gap closed elsewhere (on the record's page, by a load) no longer shows. One catalog per flow.
 */
async function refreshOpenRuns(supabase: SupabaseClient, runs: OnboardingRun[], options: { clientId: string | null; today: string } & ReadDates): Promise<OnboardingRun[]> {
  const catalogs = new Map<FlowKey, Promise<OnboardingCatalog>>();
  const catalogFor = (flow: FlowKey) => {
    if (!catalogs.has(flow)) catalogs.set(flow, loadOnboardingCatalog(supabase, flow, options.clientId));
    return catalogs.get(flow)!;
  };
  return Promise.all(runs.map(async (run) => {
    if (run.status !== 'OPEN') return run;
    const catalog = await catalogFor(run.flow);
    const [picked, made] = await Promise.all([
      recordsOnFile(supabase, pickedIds(run.input.root)),
      madeRecordsOnFile(supabase, catalog, madeIds(run.input.root), options),
    ]);
    // Read as it would reopen: each record made with its values on file.
    const input = inputWithValuesOnFile(run.input, made.current);
    const plan = planOnboarding(run.flow, input, { catalog, existing: new Map([...picked, ...made.existing]), current: made.current, linkedOnFile: made.linkedOnFile, takenCodes: new Set(), today: options.today });
    return { ...run, gaps: plan.gaps, toFinish: gapCount(plan.gaps), records: run.records.map((row) => ({ ...row, name: made.existing.get(row.id)?.name || row.name })) };
  }));
}

/** One run, ready to reopen: each record it made shows its values on file, and what is left is worked out again. */
export async function loadOnboardingRun(supabase: SupabaseClient, runId: string, options: { clientId: string | null; today: string } & ReadDates): Promise<{ run: OnboardingRun; catalog: OnboardingCatalog } | null> {
  const row = await loadRunRow(supabase, runId);
  if (!row) return null;
  const catalog = await loadOnboardingCatalog(supabase, row.flow_key, options.clientId || row.client_id);
  const run = runOf(row);
  if (run.status !== 'OPEN') return { run, catalog };
  const made = await madeRecordsOnFile(supabase, catalog, madeIds(run.input.root), options);
  const [fresh] = await refreshOpenRuns(supabase, [run], { ...options, clientId: options.clientId || row.client_id });
  return { run: { ...fresh, input: inputWithValuesOnFile(run.input, made.current, made.existing) }, catalog };
}

const RUNS_CAP = 100;

/** The client's drafts and open runs, newest saved first, with what is left worked out again. */
export async function listOnboardingRuns(supabase: SupabaseClient, options: { clientId: string | null; today: string } & ReadDates): Promise<OnboardingRun[]> {
  let query = supabase.from('onboarding_runs').select(RUN_COLUMNS).in('status', ['DRAFT', 'OPEN']).order('updated_at', { ascending: false }).limit(RUNS_CAP);
  if (options.clientId) query = query.eq('client_id', options.clientId);
  const found = (await rows<RunRow>(query)).map(runOf);
  return refreshOpenRuns(supabase, found, options);
}

/** The open runs that made a record: the record page offers Finish onboarding. */
export async function openRunsForRecord(supabase: SupabaseClient, entityId: string, options: { clientId: string | null; today: string } & ReadDates): Promise<OnboardingRun[]> {
  if (!isUuid(entityId)) return [];
  const found = (await rows<RunRow>(supabase.from('onboarding_runs').select(RUN_COLUMNS).eq('status', 'OPEN')
    .contains('records', [{ id: entityId }]).order('updated_at', { ascending: false }).limit(5))).map(runOf);
  return refreshOpenRuns(supabase, found, options);
}
