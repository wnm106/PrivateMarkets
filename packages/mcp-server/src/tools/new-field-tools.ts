/**
 * New fields for the assistant: the wording a client's files use that the
 * catalog does not hold yet, the duplicate check, and the reviewer's decision.
 * The same list and tabs the Import maps page shows (docs/NEW_FIELDS.md).
 */

import { checkNewField, decideNewField, getNewField, listNewFields, reopenNewField, shareNewField, type DecisionAction } from '../feeds/new-fields';
import { fillNewFieldFromFiles } from '../feeds/new-field-fill';
import { NEW_FIELD_TABS, newFieldTabs, type NewFieldTab } from '../feeds/new-field-tabs';
import { requireLoadWrite, sessionClientId } from '../feeds/session-client';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

async function actorOf(supabase: Parameters<ToolDefinition['execute']>[1]): Promise<string | null> {
  const who = await supabase.auth.getUser().catch(() => null);
  return who?.data?.user?.id ?? null;
}

const page = (id?: string) => (id ? `/maps?field=${encodeURIComponent(id)}` : '/maps');

const getNewFieldTool: ToolDefinition = {
  name: 'get_new_field',
  effect: 'read',
  description:
    "Wording found in this client's files that no field or alias holds yet, as the Import maps page (/maps, New fields) shows it. With no id: every candidate, open ones first, with its record type, how many files used it, its status (Open, Added from a load, Alias, New field, Worked out, This file only, Ignored) and the check's suggestion. With an id: its tabs as the page builds them: match (the duplicate check's verdict, confidence and reason, each test's finding, the closest fields, and the decision), files (each file it was seen in, with the file's As Of date and when it was read) and history. Use it to answer whether a file's line or column is already a field, which new fields are waiting, or what was decided and when.",
  category: 'import',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'A candidate id from the list this tool returns with no id.' },
      tabs: { type: 'array', items: { type: 'string', enum: [...NEW_FIELD_TABS] }, description: 'Only these tabs. Leave out for all three.' },
    },
  },
  execute: async (args, supabase) => {
    const clientId = await sessionClientId(supabase);
    if (!args.id) return { fields: (await listNewFields(clientId)).slice(0, 120), page: page() };
    const field = await getNewField(clientId, String(args.id));
    if (!field) return { error: 'That new field was not found for this client.' };
    const tabs = newFieldTabs(field);
    const wanted = Array.isArray(args.tabs) && args.tabs.length ? (args.tabs as string[]).filter((key): key is NewFieldTab => (NEW_FIELD_TABS as readonly string[]).includes(key)) : [...NEW_FIELD_TABS];
    return { field: { id: field.id, wording: field.wording, recordType: field.domainCode, status: field.statusLabel }, page: page(field.id), tabs: Object.fromEntries(wanted.map((key) => [key, tabs[key]])) };
  },
};

const checkNewFieldTool: ToolDefinition = {
  name: 'check_new_field',
  effect: 'stage',
  description:
    'Run the duplicate check for one new-field candidate again and keep its answer on it: words (names, aliases, finance synonyms, qualifiers such as Adjusted or LTM), meaning (field cards closest in an embedding, when an embedding key is set), figures (equal to a field beside it in the same file, or to a sum or difference of two) and a model, whose answer alone is never above 75% sure. Returns the verdict (alias, qualified, calculated, new), the field or formula, the confidence, the reason, each test\'s finding and the closest fields. Changes no field or alias.',
  category: 'import',
  inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The candidate, from get_new_field.' } }, required: ['id'] },
  execute: async (args, supabase) => {
    const clientId = await sessionClientId(supabase);
    const field = await checkNewField(clientId, String(args.id), { actorId: await actorOf(supabase) });
    return { headline: field.recommendation ? `${field.wording}: ${field.recommendation.verdict}${field.recommendation.attributeName ? ` ${field.recommendation.attributeName}` : ''} (${Math.round(field.recommendation.confidence * 100)}%). ${field.recommendation.reason}` : 'Checked.', page: page(field.id), match: newFieldTabs(field).match.data };
  },
};

const decideNewFieldTool: ToolDefinition = {
  name: 'decide_new_field',
  effect: 'write',
  description:
    "Record a person's decision on a new-field candidate, once they have said it. action: alias (attributeId of the field it means), new_field (attributeCode, attributeName, dataType, and optionally description, unit, section, relatedAttributeId for a qualified version such as Adjusted EBITDA beside EBITDA), calculated (formula in field names; nothing is stored), map_only (this file only; it opens again on the next file) or ignore (it stops coming back). scope is client (this client only, the default) or shared (every client; platform staff only). A new field the check judged to be an existing one is refused unless notSameReason gives the person's reason. Aliases and fields are written with a Known date from now; nothing stored is rewritten. Set undo to retire the alias the last decision added (kept on record with the date it stopped) and open the candidate again, or share to make a client's alias or field shared (staff only).",
  category: 'domain-write',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      action: { type: 'string', enum: ['alias', 'new_field', 'calculated', 'map_only', 'ignore'] },
      scope: { type: 'string', enum: ['client', 'shared'] },
      reason: { type: 'string', description: 'Why, in the person\'s words.' },
      attributeId: { type: 'string', description: 'For alias: the field id, from the fields get_new_field lists.' },
      attributeCode: { type: 'string' },
      attributeName: { type: 'string' },
      dataType: { type: 'string', description: 'STRING, NUMBER, INTEGER, DECIMAL, BOOLEAN, DATE, CURRENCY, PERCENTAGE' },
      description: { type: 'string' },
      unit: { type: 'string' },
      section: { type: 'string' },
      relatedAttributeId: { type: 'string' },
      notSameReason: { type: 'string' },
      formula: { type: 'string' },
      undo: { type: 'boolean' },
      share: { type: 'boolean' },
    },
    required: ['id'],
  },
  execute: async (args, supabase) => {
    await requireLoadWrite(supabase);
    const id = String(args.id);
    if (args.undo) return { headline: 'Decision undone; the candidate is open again.', result: await reopenNewField(supabase, id, args.reason ? String(args.reason) : null), page: page(id) };
    if (args.share) return { headline: 'Made shared.', result: await shareNewField(supabase, id), page: page(id) };
    if (!args.action) throw new Error('action is required.');
    const result = await decideNewField(supabase, id, {
      action: String(args.action) as DecisionAction,
      scope: args.scope === 'shared' ? 'shared' : 'client',
      reason: args.reason ? String(args.reason) : null,
      attributeId: args.attributeId ? String(args.attributeId) : null,
      attributeCode: args.attributeCode ? String(args.attributeCode) : null,
      attributeName: args.attributeName ? String(args.attributeName) : null,
      dataType: args.dataType ? String(args.dataType) : null,
      description: args.description ? String(args.description) : null,
      unit: args.unit ? String(args.unit) : null,
      section: args.section ? String(args.section) : null,
      relatedAttributeId: args.relatedAttributeId ? String(args.relatedAttributeId) : null,
      notSameReason: args.notSameReason ? String(args.notSameReason) : null,
      formula: args.formula ? String(args.formula) : null,
    });
    return { headline: `Decided: ${result.status}${result.attribute_code ? ` ${result.attribute_code}` : ''}.`, result, page: page(id) };
  },
};

const fillNewFieldTool: ToolDefinition = {
  name: 'fill_new_field',
  effect: 'write',
  description:
    'Fill a decided alias or new field from the files its wording was seen in before the decision. Each file is loaded again with only that field: a new batch whose As Of is the file\'s own date and whose Known is now, so reports as Known before the fill are unchanged. The saved map and other values stay as they were. A statement file is read again first. Returns each file and whether it was filled. Ask the person before calling it.',
  category: 'domain-write',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  execute: async (args, supabase) => {
    const clientId = await requireLoadWrite(supabase);
    const { results, field } = await fillNewFieldFromFiles(clientId, String(args.id), { actorId: await actorOf(supabase), session: supabase });
    const filled = results.filter((one) => one.status === 'filled').length;
    return { headline: `${field}: filled from ${filled} of ${results.length} file${results.length === 1 ? '' : 's'}.`, results, page: page(String(args.id)) };
  },
};

export function registerNewFieldTools(registry: ToolRegistry): void {
  registry.registerTool(getNewFieldTool);
  registry.registerTool(checkNewFieldTool);
  registry.registerTool(decideNewFieldTool);
  registry.registerTool(fillNewFieldTool);
}
