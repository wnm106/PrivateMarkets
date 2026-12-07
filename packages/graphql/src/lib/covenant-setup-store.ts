/**
 * Reading and writing a covenant setup, as the signed-in person.
 *
 * A covenant is set up whole or not at all: the record, its link to the deal,
 * its level and first test, the lines of its calculation, and a stored
 * calculation. If any of those fails, the record is deactivated. Everything is
 * dated from the start of the covenant's history, not from today, so past
 * quarters calculate.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { recordCovenantCertificate } from './borrower-financials-store';
import { mapCovenantChoice, mapCovenantTest, type CovenantTest } from './covenant-test';
import {
  COVENANT_METRICS,
  covenantFacts,
  dayWords,
  parseCovenantPlans,
  setupHeadline,
  type CovenantFacts,
  type CovenantLinePlan,
  type CovenantOutcome,
  type CovenantPlan,
} from './covenant-setup';
import { asOfDate, knowledgeInstant, links, loadEntities, loadEntityStates, text, valuesFor } from './fund-surface';
import { writeGoldenValue } from './golden-write';

/** Where a new covenant's values and links start, unless its first test is earlier. */
const HISTORY_START = '2020-01-01';
/** The stored calculation is built from this date, or from the first test when that is earlier. */
const RECALCULATE_FROM = '2024-01-01';

interface Deal {
  id: string;
  code: string;
  name: string;
  clientId: string;
}

interface LibraryDefinition {
  id: string;
  name: string;
  description: string | null;
  metric: string | null;
  isHouse: boolean;
  lines: CovenantLinePlan[];
}

function fail(error: { message?: string } | null | undefined, fallback: string): never {
  throw new Error(error?.message || fallback);
}

const earlier = (a: string, b: string) => (a < b ? a : b);

async function readDeal(supabase: SupabaseClient, dealId: string): Promise<Deal> {
  if (!dealId) throw new Error('dealId is required: the id of the deal, from search_entities.');
  const [found] = await loadEntities(supabase, [dealId]);
  if (!found) throw new Error('The deal was not found, or you may not see it.');
  if (found.domain_code !== 'DEAL') throw new Error(`${found.entity_name} is not a deal. A covenant belongs to a deal.`);
  return { id: found.id, code: found.entity_code, name: found.entity_name, clientId: found.client_id || '' };
}

async function readStatementLines(supabase: SupabaseClient): Promise<Map<string, string>> {
  const list = await supabase.schema('metadata_register').from('reference_lists').select('id').eq('list_code', 'COVENANT_LINE').limit(1);
  if (list.error || !list.data?.[0]) fail(list.error, 'The statement lines a covenant can read are not set up.');
  const values = await supabase.schema('metadata_register').from('reference_list_values').select('value_code, value_label, display_order').eq('list_id', list.data![0].id).order('display_order');
  if (values.error) fail(values.error, 'The statement lines could not be read.');
  return new Map((values.data || []).map((row: { value_code: string; value_label: string }) => [row.value_code, row.value_label]));
}

async function readTest(supabase: SupabaseClient, covenantId: string): Promise<CovenantTest | null> {
  const { data, error } = await supabase.rpc('covenant_test', { p_covenant_id: covenantId, p_as_of: null, p_history: 0 });
  if (error) fail(error, 'The covenant could not be read.');
  return data ? mapCovenantTest(data as Record<string, unknown>) : null;
}

async function dealCovenants(supabase: SupabaseClient, dealId: string): Promise<CovenantTest[]> {
  const { data, error } = await supabase.rpc('deal_covenant_tests', { p_deal_id: dealId, p_as_of: null });
  if (error) fail(error, "The deal's covenants could not be read.");
  return (Array.isArray(data) ? data : []).filter(Boolean).map((row) => mapCovenantTest(row as Record<string, unknown>));
}

function linesOf(test: CovenantTest | null): CovenantLinePlan[] {
  return (test?.components || [])
    .filter((row) => row.active && row.line)
    .map((row) => ({
      name: row.name,
      side: row.side,
      statementLine: row.line as string,
      subtract: row.sign === 'SUBTRACT',
      period: row.measure as CovenantLinePlan['period'],
      capType: row.capType as CovenantLinePlan['capType'],
      capValue: row.capValue,
      clause: row.clause,
    }));
}

async function readLibrary(supabase: SupabaseClient): Promise<LibraryDefinition[]> {
  const { data, error } = await supabase.rpc('covenant_library', { p_as_of: null });
  if (error) fail(error, 'The definition library could not be read.');
  const choices = (Array.isArray(data) ? data : []).map((row) => mapCovenantChoice(row as Record<string, unknown>));
  return Promise.all(choices.map(async (choice) => ({
    id: choice.id,
    name: choice.name,
    description: choice.description,
    metric: choice.metric,
    isHouse: choice.isHouse,
    lines: linesOf(await readTest(supabase, choice.id)),
  })));
}

/** The quarters of statements on file for the deal's borrower. */
async function statementCount(supabase: SupabaseClient, dealId: string): Promise<number> {
  const today = asOfDate(null);
  const known = knowledgeInstant(null);
  const borrowers = await links(supabase, 'DEAL_ISSUER', 'parent_entity_id', [dealId], today, known);
  const statements = await links(supabase, 'STATEMENT_ISSUER', 'child_entity_id', borrowers.map((row) => row.child_entity_id), today, known);
  return new Set(statements.map((row) => row.parent_entity_id)).size;
}

/** What a person or the assistant needs to know before setting covenants up on a deal. */
export async function loadCovenantOptions(supabase: SupabaseClient, dealId: string) {
  const deal = await readDeal(supabase, dealId);
  const [statementLines, existing, library, statements] = await Promise.all([
    readStatementLines(supabase),
    dealCovenants(supabase, deal.id),
    readLibrary(supabase),
    statementCount(supabase, deal.id),
  ]);
  return {
    deal: { id: deal.id, name: deal.name },
    borrowerStatementsOnFile: statements,
    covenantsOnDeal: existing.map((test) => ({ covenantId: test.covenantId, name: test.name, metric: test.metric, direction: test.direction, level: test.level, calculated: test.value, testDate: test.testDate })),
    libraryDefinitions: library.map((definition) => ({
      definitionId: definition.id,
      name: definition.name,
      description: definition.description,
      metric: definition.metric,
      isHouseStandard: definition.isHouse,
      lines: definition.lines,
    })),
    statementLines: [...statementLines].map(([statementLine, label]) => ({ statementLine, label })),
  };
}

interface Prepared {
  deal: Deal;
  plans: CovenantPlan[];
  statementLines: Map<string, string>;
  definitions: Map<string, LibraryDefinition>;
  statements: number;
  /** The covenants the setup restates, by id. */
  replaced: Map<string, { id: string; name: string; metric: string | null; components: string[] }>;
}

/** The covenants a setup restates, active or not, that are on the deal, with their metric and lines. */
async function replacedCovenants(supabase: SupabaseClient, dealId: string, ids: string[]): Promise<Map<string, { id: string; name: string; metric: string | null; components: string[] }>> {
  const found = new Map<string, { id: string; name: string; metric: string | null; components: string[] }>();
  if (!ids.length) return found;
  const asOf = asOfDate(null);
  const knowledge = knowledgeInstant(null);
  const onDeal = [...new Set((await links(supabase, 'COVENANT_DEAL', 'child_entity_id', [dealId], asOf, knowledge)).map((row) => row.parent_entity_id))].filter((id) => ids.includes(id));
  if (!onDeal.length) return found;
  const [records, metric, components] = await Promise.all([
    loadEntityStates(supabase, onDeal),
    supabase.from('attribute_register').select('id').eq('attribute_code', 'COVENANT_METRIC').maybeSingle(),
    links(supabase, 'COMPONENT_COVENANT', 'child_entity_id', onDeal, asOf, knowledge),
  ]);
  const metrics = new Map<string, string>();
  if (metric.data?.id) {
    const values = await valuesFor(supabase, onDeal, new Map([['COVENANT_METRIC', { id: metric.data.id as string, code: 'COVENANT_METRIC' }]]), asOf, knowledge);
    for (const id of onDeal) {
      const value = text(values.get(`${id}|${metric.data.id}`));
      if (value) metrics.set(id, value);
    }
  }
  for (const row of records) {
    found.set(row.id, {
      id: row.id,
      name: row.entity_name,
      metric: metrics.get(row.id) || null,
      components: components.filter((link) => link.child_entity_id === row.id).map((link) => link.parent_entity_id),
    });
  }
  return found;
}

/** Everything that can be checked before a record is written. */
async function prepare(supabase: SupabaseClient, input: { dealId: string; covenants: unknown }): Promise<Prepared> {
  const deal = await readDeal(supabase, input.dealId);
  const statementLines = await readStatementLines(supabase);
  const plans = parseCovenantPlans(input.covenants, statementLines);
  const [existing, library, statements] = await Promise.all([
    dealCovenants(supabase, deal.id),
    plans.some((plan) => plan.definitionId) ? readLibrary(supabase) : Promise.resolve([]),
    statementCount(supabase, deal.id),
  ]);
  const definitions = new Map(library.map((definition) => [definition.id, definition]));
  const problems: string[] = [];
  const replaced = await replacedCovenants(supabase, deal.id, plans.map((plan) => plan.replaces).filter((id): id is string => Boolean(id)));
  for (const plan of plans) {
    const label = COVENANT_METRICS[plan.metric].label.toLowerCase();
    if (plan.replaces) {
      const old = replaced.get(plan.replaces);
      if (!old) problems.push(`${plan.name} replaces a covenant that is not on ${deal.name}.`);
      else if (old.metric && old.metric !== plan.metric) problems.push(`${plan.name} is a ${label} covenant, and the one it replaces, "${old.name}", is not.`);
    }
    const same = existing.find((test) => test.metric === plan.metric && test.covenantId !== plan.replaces);
    if (same) problems.push(`${deal.name} already has a ${label} covenant, "${same.name}". It was not set up again; restate it by passing its id as replaces, or change it on its own page.`);
    if (!plan.definitionId) continue;
    const definition = definitions.get(plan.definitionId);
    if (!definition) problems.push(`${plan.name}: ${plan.definitionId} is not a library definition. Use a definitionId from get_covenant_options.`);
    else if (definition.metric !== plan.metric) problems.push(`${plan.name} is a ${label} covenant, and "${definition.name}" defines something else.`);
    else if (definition.lines.length === 0) problems.push(`"${definition.name}" has no lines in force.`);
  }
  if (problems.length > 0) throw new Error(problems.join(' '));
  return { deal, plans, statementLines, definitions, statements, replaced };
}

export interface CovenantSetupSummary {
  title: string;
  items: CovenantFacts[];
  warnings: string[];
}

/** The setup in the words of the person who confirms it. Writes nothing. */
export async function reviewCovenantSetup(supabase: SupabaseClient, input: { dealId: string; covenants: unknown }): Promise<CovenantSetupSummary> {
  const { deal, plans, statementLines, definitions, statements } = await prepare(supabase, input);
  const items = plans.map((plan) => {
    const library = plan.definitionId ? definitions.get(plan.definitionId)! : null;
    return covenantFacts(plan, { name: library?.name || null, lines: library ? library.lines : plan.lines }, statementLines);
  });
  const warnings: string[] = [];
  if (statements === 0) warnings.push("No borrower statements are on file for this deal, so nothing can be calculated until they are loaded.");
  for (const plan of plans) {
    if (plan.definitionId) warnings.push(`${plan.name} uses a library calculation. Check it against the credit agreement's definition.`);
  }
  return {
    title: `Set up ${plans.length} covenant${plans.length === 1 ? '' : 's'} on ${deal.name}`,
    items,
    warnings,
  };
}

interface Attribute {
  id: string;
  type: string;
  rank: number | null;
}

async function readAttributes(supabase: SupabaseClient, codes: string[]): Promise<Map<string, Attribute>> {
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code, data_type, default_precedence_rank').in('attribute_code', codes);
  if (error) fail(error, 'The covenant attributes could not be read.');
  const found = new Map<string, Attribute>((data || []).map((row: { id: string; attribute_code: string; data_type: string; default_precedence_rank: number | null }) => [row.attribute_code, { id: row.id, type: row.data_type, rank: row.default_precedence_rank }]));
  const missing = codes.filter((one) => !found.has(one));
  if (missing.length > 0) throw new Error(`Covenants are not fully set up on this platform: ${missing.join(', ')} missing.`);
  return found;
}

const ATTRIBUTES = [
  'COVENANT_METRIC', 'COVENANT_DIRECTION', 'COVENANT_UNIT', 'COVENANT_LEVEL', 'COVENANT_FIRST_TEST',
  'COMPONENT_SIDE', 'COMPONENT_LINE', 'COMPONENT_SIGN', 'COMPONENT_MEASURE', 'COMPONENT_CAP_TYPE', 'COMPONENT_CAP_VALUE', 'COMPONENT_CLAUSE',
];

interface Writer {
  supabase: SupabaseClient;
  deal: Deal;
  attributes: Map<string, Attribute>;
  sourceId: string;
  templates: Map<string, string>;
}

async function writer(supabase: SupabaseClient, deal: Deal): Promise<Writer> {
  const attributes = await readAttributes(supabase, ATTRIBUTES);
  const source = await supabase.schema('entity_instances').from('source_registry').select('id').eq('source_code', 'MANUAL').single();
  if (source.error || !source.data?.id) fail(source.error, 'The Manual Entry source is not registered.');
  const templates = await supabase.from('domain_templates').select('id, template_code').in('template_code', ['DEAL_COVENANT_STANDARD', 'COVENANT_COMPONENT_STANDARD']);
  if (templates.error) fail(templates.error, 'The covenant templates could not be read.');
  return {
    supabase,
    deal,
    attributes,
    sourceId: source.data!.id as string,
    templates: new Map((templates.data || []).map((row: { id: string; template_code: string }) => [row.template_code, row.id])),
  };
}

async function createRecord(to: Writer, input: { code: string; name: string; domainCode: string; description: string | null }): Promise<string> {
  const { data, error } = await to.supabase
    .from('master_entities')
    .insert({
      entity_code: input.code,
      entity_name: input.name,
      domain_code: input.domainCode,
      template_id: to.templates.get(`${input.domainCode}_STANDARD`) ?? null,
      description: input.description,
      client_id: to.deal.clientId,
    })
    .select('id')
    .single();
  if (error || !data?.id) fail(error, `${input.name} could not be created.`);
  return data!.id as string;
}

async function link(to: Writer, parentId: string, childId: string, relationshipCode: string, relationshipType: string, validFrom: string): Promise<void> {
  const { error } = await to.supabase.from('entity_relationships').insert({
    parent_entity_id: parentId,
    child_entity_id: childId,
    relationship_type: relationshipType,
    relationship_code: relationshipCode,
    is_primary: true,
    valid_from: validFrom,
  });
  if (error) fail(error, `The link "${relationshipType}" could not be saved.`);
}

async function put(to: Writer, entityId: string, attributeCode: string, value: string | number, validFrom: string): Promise<void> {
  const attribute = to.attributes.get(attributeCode)!;
  await writeGoldenValue(to.supabase, {
    entityId,
    attributeId: attribute.id,
    sourceId: to.sourceId,
    validFrom,
    value: {
      golden_value: String(value),
      golden_value_numeric: typeof value === 'number' ? value : null,
      golden_value_date: attribute.type === 'DATE' ? String(value) : null,
      precedence_rank: attribute.rank,
    },
  });
}

async function deactivate(supabase: SupabaseClient, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const { error } = await supabase.from('master_entities').update({ is_active: false }).in('id', ids);
  return !error;
}

async function createCovenant(to: Writer, plan: CovenantPlan, entityCode: string, created: string[]): Promise<string> {
  const start = earlier(plan.firstTest, HISTORY_START);
  const id = await createRecord(to, {
    code: entityCode,
    name: plan.name,
    domainCode: 'DEAL_COVENANT',
    description: plan.source,
  });
  created.push(id);
  await link(to, id, to.deal.id, 'COVENANT_DEAL', 'Covenant of deal', start);
  await put(to, id, 'COVENANT_METRIC', plan.metric, start);
  await put(to, id, 'COVENANT_DIRECTION', plan.direction, start);
  await put(to, id, 'COVENANT_UNIT', plan.unit, start);
  await put(to, id, 'COVENANT_FIRST_TEST', plan.firstTest, start);
  await put(to, id, 'COVENANT_LEVEL', plan.level, start);
  for (const step of plan.stepDowns) await put(to, id, 'COVENANT_LEVEL', step.level, step.from);

  if (plan.definitionId) {
    // Copies the library's lines and stores the calculation.
    const { error } = await to.supabase.rpc('copy_covenant_definition', { p_covenant_id: id, p_from_covenant_id: plan.definitionId, p_effective_from: start });
    if (error) fail(error, 'The calculation could not be copied from the library.');
    return id;
  }

  for (const [index, line] of plan.lines.entries()) {
    const componentId = await createRecord(to, {
      code: `${entityCode}-C${index + 1}`,
      name: line.name,
      domainCode: 'COVENANT_COMPONENT',
      description: null,
    });
    created.push(componentId);
    await link(to, componentId, id, 'COMPONENT_COVENANT', 'Component of covenant', start);
    await put(to, componentId, 'COMPONENT_SIDE', line.side, start);
    await put(to, componentId, 'COMPONENT_LINE', line.statementLine, start);
    await put(to, componentId, 'COMPONENT_SIGN', line.subtract ? 'SUBTRACT' : 'ADD', start);
    await put(to, componentId, 'COMPONENT_MEASURE', line.period, start);
    await put(to, componentId, 'COMPONENT_CAP_TYPE', line.capType, start);
    if (line.capValue !== null) await put(to, componentId, 'COMPONENT_CAP_VALUE', line.capValue, start);
    if (line.clause) await put(to, componentId, 'COMPONENT_CLAUSE', line.clause, start);
  }
  // Recalculating writes the borrower's statement targets from this covenant's limit; their notes name this setup.
  const setBy = [
    `${plan.replaces ? 'restating' : 'setting up'} covenant "${plan.name}"`,
    plan.certificate ? `from the compliance certificate for ${plan.certificate.testDate}` : null,
    plan.source ? `(${plan.source})` : null,
  ].filter(Boolean).join(' ');
  const { error } = await to.supabase.rpc('recalculate_covenant', { p_covenant_id: id, p_from: earlier(plan.firstTest, RECALCULATE_FROM), p_set_by: setBy });
  if (error) fail(error, 'The covenant could not be calculated.');
  return id;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String((error as { message?: unknown })?.message || error));

/** Sets the covenants up and reads each one back, so the answer is what the platform now calculates. */
export async function setUpCovenants(supabase: SupabaseClient, input: { dealId: string; covenants: unknown }, now: Date = new Date()) {
  const { deal, plans, replaced } = await prepare(supabase, input);
  const to = await writer(supabase, deal);
  const stamp = now.getTime().toString(36).toUpperCase();
  const outcomes: CovenantOutcome[] = [];

  for (const [index, plan] of plans.entries()) {
    const blank: CovenantOutcome = { name: plan.name, id: null, unit: plan.unit, direction: plan.direction, level: plan.level, value: null, testDate: null, status: 'NO_DATA', missing: [], problem: null };
    const created: string[] = [];
    let id: string;
    try {
      id = await createCovenant(to, plan, `${deal.code}-COV-${stamp}-${index + 1}`, created);
    } catch (error) {
      const removed = await deactivate(supabase, created);
      outcomes.push({ ...blank, problem: `${message(error)}${removed ? ' Nothing was kept.' : ' A part-made record is left on the deal; delete it before trying again.'}` });
      continue;
    }
    const notes: string[] = [];
    const old = plan.replaces ? replaced.get(plan.replaces) : null;
    if (old) {
      // The restated covenant takes over; the old one and its lines stop being tested and keep their history.
      if (!(await deactivate(supabase, [old.id, ...old.components]))) notes.push(`"${old.name}" could not be made inactive, so the deal has two ${COVENANT_METRICS[plan.metric].label.toLowerCase()} covenants until it is.`);
    }
    if (plan.certificate) {
      try {
        await recordCovenantCertificate(supabase, { covenantId: id, testDate: plan.certificate.testDate, value: plan.certificate.value, note: plan.source || undefined });
      } catch (error) {
        notes.push(`The certificate figure for ${dayWords(plan.certificate.testDate)} was not saved: ${message(error)}`);
      }
    }
    try {
      const test = await readTest(supabase, id);
      outcomes.push({
        ...blank,
        id,
        level: test?.level ?? plan.level,
        value: test?.value ?? null,
        testDate: test?.testDate ?? null,
        status: test?.status ?? 'NO_DATA',
        missing: test?.missing ?? [],
        problem: notes.join(' ') || null,
      });
    } catch (error) {
      outcomes.push({ ...blank, id, problem: [...notes, `It was saved, but could not be read back: ${message(error)}`].join(' ') });
    }
  }

  const headline = setupHeadline(deal, outcomes);
  return {
    ...(outcomes.every((outcome) => !outcome.id) ? { error: headline } : {}),
    headline,
    covenants: outcomes,
  };
}
