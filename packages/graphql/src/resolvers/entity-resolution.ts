import type { SupabaseClient } from '@supabase/supabase-js';
import type { Context } from '../context';
import { type ChildRecord } from '../lib/entity-resolution/children';
import { walkEntityGraph, type GraphEdge } from '../lib/entity-resolution/graph';
import {
  compareAttributes,
  findCandidates,
  sameEntityType,
  scorePair,
  type MatchableEntity,
  type MatchClause,
  type MatchRule,
} from '../lib/entity-resolution/match';
import { MATCH_ALGORITHMS, type MatchAlgorithm } from '../lib/entity-resolution/similarity';
import { matchRuleFromRows } from '../lib/entity-resolution/resolve';

const ALGORITHMS = new Set<string>(MATCH_ALGORITHMS);
const POPULATION_CAP = 8000;

function asAttributes(value: unknown): Record<string, string> {
  const source = typeof value === 'string' ? safeParse(value) : value;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
  const attributes: Record<string, string> = {};
  for (const [key, raw] of Object.entries(source as Record<string, unknown>)) {
    if (raw == null) continue;
    const text = typeof raw === 'object' && raw && 'value' in raw ? (raw as { value: unknown }).value : raw;
    if (text == null) continue;
    const printed = String(text).trim();
    if (printed) attributes[key] = printed;
  }
  return attributes;
}

function safeParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

/** A rule's auto-match score: blank keeps the default, otherwise 0 to 100. */
function autoScoreInput(value: unknown): number | null {
  if (value == null || value === '') return null;
  const score = Number(value);
  if (!Number.isFinite(score) || score < 0 || score > 100) throw new Error('Auto-match score must be between 0 and 100.');
  return score;
}

/** The database has no auto_score or domain_codes column yet. */
function missingLoadColumns(error: { code?: string; message?: string }): boolean {
  return (error.code === '42703' || error.code === 'PGRST204') && /auto_score|domain_codes/.test(error.message || '');
}

/** Record types, upper-cased, each once. */
function domainCodesInput(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((code) => String(code ?? '').trim().toUpperCase()).filter((code) => /^[A-Z][A-Z0-9_]{0,99}$/.test(code)))];
}

async function loadRules(supabase: SupabaseClient): Promise<Array<MatchRule & { id: string }>> {
  const { data: rules, error } = await supabase.from('match_rules').select('*').order('rule_code');
  if (error) throw error;
  const { data: clauses, error: clauseError } = await supabase.from('match_rule_clauses').select('*').order('clause_code');
  if (clauseError) throw clauseError;
  return (rules || []).map((rule) => matchRuleFromRows(rule, clauses || []));
}

async function loadPopulation(supabase: SupabaseClient): Promise<{ entities: MatchableEntity[]; truncated: boolean }> {
  const { data, error } = await supabase.rpc('entity_resolution_population');
  if (error) {
    throw new Error(error.message || 'Entity resolution is not available until migration 00061 is applied.');
  }
  const rows = data || [];
  return {
    truncated: rows.length >= POPULATION_CAP,
    entities: rows.map((row: any) => ({
      id: row.id,
      entityCode: row.entity_code,
      entityName: row.entity_name,
      domainCode: row.domain_code,
      clientId: row.client_id,
      createdAt: row.created_at || null,
      attributes: asAttributes(row.attributes),
    })),
  };
}

function entityRef(entity: MatchableEntity | undefined, id: string, relationshipCount = 0, children: ChildRecord[] = []) {
  return {
    id,
    entityCode: entity?.entityCode || id,
    entityName: entity?.entityName || 'Unknown entity',
    domainCode: entity?.domainCode || '',
    createdAt: entity?.createdAt || null,
    relationshipCount,
    children,
  };
}

function presentPair(
  pair: ReturnType<typeof scorePair>,
  byId: Map<string, MatchableEntity>,
  counts: Map<string, number>,
  childrenOf: Map<string, ChildRecord[]>,
) {
  if (!pair) return null;
  return {
    score: pair.score,
    ruleCode: pair.ruleCode,
    ruleName: pair.ruleName,
    reasons: pair.reasons,
    left: entityRef(byId.get(pair.leftId), pair.leftId, counts.get(pair.leftId) || 0, childrenOf.get(pair.leftId) || []),
    right: entityRef(byId.get(pair.rightId), pair.rightId, counts.get(pair.rightId) || 0, childrenOf.get(pair.rightId) || []),
  };
}

function assertClause(clause: any) {
  const algorithm = String(clause.algorithm || '');
  if (!ALGORITHMS.has(algorithm)) {
    throw new Error(`Unknown match algorithm "${algorithm}". Use exact, jaro_winkler, levenshtein, or jaccard.`);
  }
  const threshold = Number(clause.threshold);
  const weight = Number(clause.weight);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new Error('Threshold must be between 0 and 1.');
  if (!Number.isFinite(weight) || weight <= 0) throw new Error('Weight must be greater than 0.');
  if (!String(clause.clauseCode || '').trim()) throw new Error('Each clause needs a code.');
  return {
    clause_code: String(clause.clauseCode).trim().toUpperCase(),
    attribute_codes: (clause.attributeCodes || []).map((code: string) => String(code).trim().toUpperCase()).filter(Boolean),
    use_entity_name: Boolean(clause.useEntityName),
    algorithm: algorithm as MatchAlgorithm,
    threshold,
    weight,
    deterministic: Boolean(clause.deterministic),
    is_active: clause.isActive !== false,
  };
}

async function replaceClauses(supabase: SupabaseClient, ruleId: string, clauses: any[]) {
  const prepared = (clauses || []).map(assertClause);
  const codes = new Set(prepared.map((clause) => clause.clause_code));
  if (codes.size !== prepared.length) throw new Error('Clause codes must be unique within a rule.');
  const { data: existing, error } = await supabase.from('match_rule_clauses').select('id, clause_code').eq('rule_id', ruleId);
  if (error) throw error;
  const byCode = new Map((existing || []).map((row: any) => [row.clause_code, row.id]));
  const remove = (existing || []).filter((row: any) => !codes.has(row.clause_code)).map((row: any) => row.id);
  if (remove.length > 0) {
    const { error: deleteError } = await supabase.from('match_rule_clauses').delete().in('id', remove);
    if (deleteError) throw deleteError;
  }
  for (const clause of prepared) {
    const id = byCode.get(clause.clause_code);
    const write = id
      ? supabase.from('match_rule_clauses').update({ ...clause, updated_at: new Date().toISOString() }).eq('id', id)
      : supabase.from('match_rule_clauses').insert({ ...clause, rule_id: ruleId });
    const { error: writeError } = await write;
    if (writeError) throw writeError;
  }
}

/**
 * The links of the client's graph. With no window, the links in force now. With a window, the links
 * valid on `asOf` or at any point since `from`, as recorded by `known` (an instant), each carrying
 * its valid and recorded dates: what the knowledge graph pop-out draws and slides through time.
 * Pages after the first are read together once the first has said how many there are.
 */
export interface EdgeWindow {
  asOf: string;
  from: string;
  known: string;
}

const EDGE_COLUMNS = 'id, parent_entity_id, child_entity_id, relationship_code, relationship_type, is_primary, metadata, valid_from, valid_to, system_from, system_to';
const EDGE_PAGE = 1000;
const EDGE_PAGES = 20;

function edgeFromRow(row: any, dated: boolean): GraphEdge {
  return {
    id: row.id,
    parentEntityId: row.parent_entity_id,
    childEntityId: row.child_entity_id,
    relationshipCode: row.relationship_code,
    relationshipType: row.relationship_type,
    isPrimary: row.is_primary,
    metadata: row.metadata || null,
    ...(dated ? { validFrom: String(row.valid_from).slice(0, 10), validTo: String(row.valid_to).slice(0, 10), knownFrom: String(row.system_from), knownTo: String(row.system_to) } : {}),
  };
}

export async function loadEdges(supabase: SupabaseClient, window?: EdgeWindow): Promise<{ edges: GraphEdge[]; total: number; truncated: boolean }> {
  const now = new Date().toISOString();
  const asOf = window?.asOf ?? now.slice(0, 10);
  const from = window?.from ?? asOf;
  const known = window?.known ?? now;
  const page = (start: number) => supabase
    .from('entity_relationships')
    .select(EDGE_COLUMNS, start === 0 ? { count: 'exact' } : undefined)
    .lte('valid_from', asOf)
    .gte('valid_to', from)
    .lte('system_from', known)
    .gt('system_to', known)
    .order('id', { ascending: true })
    .range(start, start + EDGE_PAGE - 1);

  const first = await page(0);
  if (first.error) throw first.error;
  const total = first.count ?? first.data?.length ?? 0;
  const pages = Math.min(EDGE_PAGES, Math.ceil(total / EDGE_PAGE));
  const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, index) => page((index + 1) * EDGE_PAGE)));
  const rows = [...(first.data || [])];
  for (const result of rest) {
    if (result.error) throw result.error;
    rows.push(...(result.data || []));
  }
  return { edges: rows.map((row) => edgeFromRow(row, Boolean(window))), total, truncated: total > EDGE_PAGES * EDGE_PAGE };
}

async function relationshipCounts(supabase: SupabaseClient, ids: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (!ids.length) return counts;
  const now = new Date().toISOString();
  const asOf = now.slice(0, 10);
  const bump = (id: string | null) => {
    if (!id) return;
    counts.set(id, (counts.get(id) || 0) + 1);
  };
  const page = async (column: 'parent_entity_id' | 'child_entity_id', chunk: string[]) => {
    const rows: Array<Record<string, string>> = [];
    const pageSize = 1000;
    for (let from = 0; from < 5000; from += pageSize) {
      const { data, error } = await supabase
        .from('entity_relationships')
        .select(column)
        .in(column, chunk)
        .lte('valid_from', asOf)
        .gte('valid_to', asOf)
        .lte('system_from', now)
        .gte('system_to', now)
        .range(from, from + pageSize - 1);
      if (error) return rows;
      rows.push(...((data || []) as Array<Record<string, string>>));
      if (!data || data.length < pageSize) break;
    }
    return rows;
  };
  for (let offset = 0; offset < ids.length; offset += 80) {
    const chunk = ids.slice(offset, offset + 80);
    const [parents, children] = await Promise.all([
      page('parent_entity_id', chunk),
      page('child_entity_id', chunk),
    ]);
    for (const row of parents) bump(row.parent_entity_id);
    for (const row of children) bump(row.child_entity_id);
  }
  return counts;
}

async function childIdsByParent(supabase: SupabaseClient, parentIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!parentIds.length) return map;
  const now = new Date().toISOString();
  const asOf = now.slice(0, 10);
  const add = (parentId: string, childId: string) => {
    const list = map.get(parentId) || [];
    if (!list.includes(childId)) list.push(childId);
    map.set(parentId, list);
  };
  const pageSize = 1000;
  for (let offset = 0; offset < parentIds.length; offset += 80) {
    const chunk = parentIds.slice(offset, offset + 80);
    for (let from = 0; from < 8000; from += pageSize) {
      const { data, error } = await supabase
        .from('entity_relationships')
        .select('parent_entity_id, child_entity_id')
        .in('parent_entity_id', chunk)
        .lte('valid_from', asOf)
        .gte('valid_to', asOf)
        .lte('system_from', now)
        .gte('system_to', now)
        .range(from, from + pageSize - 1);
      if (error) throw new Error(error.message);
      for (const row of data || []) add(row.parent_entity_id, row.child_entity_id);
      if (!data || data.length < pageSize) break;
    }
  }
  return map;
}

async function rememberEntities(supabase: SupabaseClient, ids: string[], byId: Map<string, MatchableEntity>) {
  const missing = ids.filter((id) => id && !byId.has(id));
  for (let offset = 0; offset < missing.length; offset += 80) {
    const chunk = missing.slice(offset, offset + 80);
    const { data, error } = await supabase
      .from('entity_master')
      .select('entity_id, entity_code, entity_name, domain_code, created_at')
      .in('entity_id', chunk);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      byId.set(row.entity_id, {
        id: row.entity_id,
        entityCode: row.entity_code,
        entityName: row.entity_name,
        domainCode: row.domain_code,
        clientId: '',
        createdAt: row.created_at || null,
        attributes: {},
      });
    }
  }
}

function childRecords(ids: string[], byId: Map<string, MatchableEntity>, descendantCounts: Map<string, number>): ChildRecord[] {
  const records: ChildRecord[] = [];
  for (const id of ids) {
    const entity = byId.get(id);
    if (!entity) continue;
    records.push({
      id: entity.id,
      entityCode: entity.entityCode,
      entityName: entity.entityName,
      domainCode: entity.domainCode,
      createdAt: entity.createdAt || null,
      descendantCount: descendantCounts.get(id) || 0,
    });
    if (records.length >= 80) break;
  }
  return records;
}

export async function countEdges(supabase: SupabaseClient, entityId: string): Promise<number> {
  const counts = await relationshipCounts(supabase, [entityId]);
  return counts.get(entityId) || 0;
}

export const entityResolutionResolvers = {
  Query: {
    matchRules: async (_: unknown, __: unknown, context: Context) => loadRules(context.supabase),

    mergeCandidates: async (_: unknown, args: { filter?: any }, context: Context) => {
      const filter = args.filter || {};
      const [{ entities, truncated: populationTruncated }, rules] = await Promise.all([
        loadPopulation(context.supabase),
        loadRules(context.supabase),
      ]);
      const result = findCandidates(entities, rules, {
        focusId: filter.entityId || null,
        query: filter.query || null,
        ruleCode: filter.ruleCode || null,
        limit: filter.limit || 50,
      });
      if (filter.entityId && !entities.some((entity) => entity.id === filter.entityId)) {
        throw new Error('That entity is not an active record you can match.');
      }
      const byId = new Map(entities.map((entity) => [entity.id, entity]));
      const ids = [...new Set(result.candidates.flatMap((pair) => [pair.leftId, pair.rightId]))];
      const [counts, directChildren] = await Promise.all([
        relationshipCounts(context.supabase, ids),
        childIdsByParent(context.supabase, ids),
      ]);
      const childIds = [...new Set([...directChildren.values()].flat())];
      await rememberEntities(context.supabase, childIds, byId);
      const grandchildren = await childIdsByParent(context.supabase, childIds);
      const descendantCounts = new Map<string, number>();
      for (const [id, kids] of grandchildren) descendantCounts.set(id, kids.length);
      const childrenOf = new Map<string, ChildRecord[]>();
      for (const [parentId, kids] of directChildren) {
        childrenOf.set(parentId, childRecords(kids, byId, descendantCounts));
      }
      const candidates = [];
      for (const pair of result.candidates) {
        const presented = presentPair(pair, byId, counts, childrenOf);
        if (presented) candidates.push(presented);
      }
      return {
        candidates,
        scannedCount: result.scannedCount,
        truncated: result.truncated || populationTruncated,
      };
    },

    mergePreview: async (
      _: unknown,
      args: { survivorId: string; retiredId: string; ruleCode?: string | null },
      context: Context,
    ) => {
      const [{ entities }, rules] = await Promise.all([
        loadPopulation(context.supabase),
        loadRules(context.supabase),
      ]);
      const survivor = entities.find((entity) => entity.id === args.survivorId);
      const retired = entities.find((entity) => entity.id === args.retiredId);
      if (!survivor || !retired) throw new Error('Both entities must be active records you can read.');
      if (!sameEntityType(survivor, retired)) throw new Error('Only records of the same type can be merged.');
      const active = rules.filter((rule) => rule.isActive && (!args.ruleCode || rule.ruleCode === args.ruleCode));
      let best = null as ReturnType<typeof scorePair>;
      for (const rule of active) {
        const scored = scorePair(survivor, retired, rule);
        if (scored && (!best || scored.score > best.score)) best = scored;
      }
      const relationshipsToMove = await countEdges(context.supabase, retired.id);
      return {
        survivor: entityRef(survivor, survivor.id),
        retired: entityRef(retired, retired.id),
        score: best?.score || 0,
        ruleName: best?.ruleName || null,
        reasons: best?.reasons || [],
        fields: compareAttributes(survivor, retired),
        relationshipsToMove,
      };
    },

    entityGraph: async (
      _: unknown,
      args: { entityId: string; depth?: number | null; relationshipCodes?: string[] | null },
      context: Context,
    ) => {
      const { edges } = await loadEdges(context.supabase);
      const walked = walkEntityGraph(args.entityId, edges, args.depth ?? 3, args.relationshipCodes);
      const ids = walked.nodes.map((node) => node.id);
      const details = new Map<string, { entity_code: string; entity_name: string; domain_code: string }>();
      for (let offset = 0; offset < ids.length; offset += 100) {
        const slice = ids.slice(offset, offset + 100);
        if (slice.length === 0) continue;
        const { data, error } = await context.supabase
          .from('entity_master')
          .select('entity_id, entity_code, entity_name, domain_code')
          .in('entity_id', slice);
        if (error) throw error;
        for (const row of data || []) details.set(row.entity_id, row);
      }
      return {
        rootId: args.entityId,
        nodes: walked.nodes.map((node) => {
          const detail = details.get(node.id);
          return {
            id: node.id,
            entityCode: detail?.entity_code || node.id.slice(0, 8),
            entityName: detail?.entity_name || 'Linked record',
            domainCode: detail?.domain_code || '',
            depth: node.depth,
            direction: node.direction,
          };
        }),
        edges: walked.edges.map((edge) => ({
          id: edge.id,
          parentEntityId: edge.parentEntityId,
          childEntityId: edge.childEntityId,
          relationshipCode: edge.relationshipCode,
          relationshipType: edge.relationshipType,
          isPrimary: Boolean(edge.isPrimary),
          metadata: edge.metadata || null,
        })),
      };
    },
  },

  Mutation: {
    mergeEntities: async (_: unknown, args: any, context: Context) => {
      try {
        const choices = (args.fieldChoices || []).map((choice: any) => ({
          attributeCode: choice.attributeCode,
          takeFrom: choice.takeFrom === 'retired' ? 'retired' : 'survivor',
        }));
        const { data, error } = await context.supabase.rpc('merge_entities', {
          p_survivor_id: args.survivorId,
          p_retired_id: args.retiredId,
          p_field_choices: choices,
          p_match_score: args.matchScore ?? null,
          p_match_reasons: args.matchReasons || [],
        });
        if (error) throw error;
        const result = data || {};
        return {
          success: true,
          survivorId: result.survivorId || args.survivorId,
          retiredId: result.retiredId || args.retiredId,
          attributesCopied: result.attributesCopied || 0,
          relationshipsMoved: result.relationshipsMoved || 0,
          intersectionsMoved: result.intersectionsMoved || 0,
          positionsMoved: result.positionsMoved || 0,
          errors: [],
        };
      } catch (error: any) {
        return {
          success: false,
          survivorId: null,
          retiredId: null,
          attributesCopied: 0,
          relationshipsMoved: 0,
          intersectionsMoved: 0,
          positionsMoved: 0,
          errors: [{ field: '', message: error.message || 'Merge failed', code: 'MERGE_FAILED' }],
        };
      }
    },

    updateMatchRule: async (_: unknown, args: { input: any }, context: Context) => {
      try {
        const input = args.input;
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (input.ruleName != null) patch.rule_name = input.ruleName;
        if (input.description != null) patch.description = input.description;
        if (input.minScore != null) {
          const minScore = Number(input.minScore);
          if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) throw new Error('Minimum score must be between 0 and 100.');
          patch.min_score = minScore;
        }
        if (input.autoScore !== undefined) patch.auto_score = autoScoreInput(input.autoScore);
        if (input.domainCodes !== undefined) patch.domain_codes = domainCodesInput(input.domainCodes);
        if (input.isActive != null) patch.is_active = input.isActive;
        let { data: updated, error } = await context.supabase.from('match_rules').update(patch).eq('id', input.id).select('id');
        // Before migration 20261202110000 the two load settings have no column: save the rest, and say so if they were set.
        let unsaved = '';
        if (error && missingLoadColumns(error)) {
          const asked = (patch.auto_score != null) || (Array.isArray(patch.domain_codes) && patch.domain_codes.length > 0);
          delete patch.auto_score;
          delete patch.domain_codes;
          ({ data: updated, error } = await context.supabase.from('match_rules').update(patch).eq('id', input.id).select('id'));
          if (asked) unsaved = 'Auto-match score and Scores names for were not saved: they need migration 20261202110000.';
        }
        if (error) throw error;
        // Row level security hides a rule the caller may not change: nothing is updated and no error comes back.
        if (!updated?.length) throw new Error('The match rule was not saved. It may not exist, or you may not edit it.');
        if (input.clauses) await replaceClauses(context.supabase, input.id, input.clauses);
        const rules = await loadRules(context.supabase);
        return { rule: rules.find((rule) => rule.id === input.id) || null, errors: unsaved ? [{ field: 'autoScore', message: unsaved, code: 'MIGRATION_PENDING' }] : [] };
      } catch (error: any) {
        return { rule: null, errors: [{ field: '', message: error.message || 'Could not save the match rule', code: 'MATCH_RULE_FAILED' }] };
      }
    },

    createMatchRule: async (_: unknown, args: { input: any }, context: Context) => {
      try {
        const input = args.input;
        const minScore = Number(input.minScore);
        if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) throw new Error('Minimum score must be between 0 and 100.');
        const { data, error } = await context.supabase
          .from('match_rules')
          .insert({
            rule_code: String(input.ruleCode || '').trim().toUpperCase(),
            rule_name: input.ruleName,
            description: input.description || null,
            min_score: minScore,
            ...(input.autoScore !== undefined ? { auto_score: autoScoreInput(input.autoScore) } : {}),
            ...(input.domainCodes !== undefined ? { domain_codes: domainCodesInput(input.domainCodes) } : {}),
            is_active: true,
          })
          .select('id')
          .single();
        if (error) throw error;
        await replaceClauses(context.supabase, data.id, input.clauses || []);
        const rules = await loadRules(context.supabase);
        return { rule: rules.find((rule) => rule.id === data.id) || null, errors: [] };
      } catch (error: any) {
        return { rule: null, errors: [{ field: '', message: error.message || 'Could not create the match rule', code: 'MATCH_RULE_FAILED' }] };
      }
    },
  },
};
